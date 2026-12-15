import { HTTPError } from "ky";
import { ChevronsDownUp, ChevronsUpDown, X } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import type { HunkTarget, LinesTarget, Part, Target } from "shared/diagram";
import type { HunkLine, Layer } from "shared/payload";
import { AskClaude } from "src/components/chat/AskClaude";
import { Composer } from "src/components/chat/Composer";
import { CodeText } from "src/components/diff/CodeText";
import { useHighlighter, usePhone } from "src/components/diff/hooks";
import { excerptStart, HUNK_LINES } from "src/components/visualize/excerpt";
import { useSource } from "src/queries/live.query";
import { useViewStore } from "src/store/view.store";
import { cn } from "src/utils/cn";
import { languageOf } from "src/utils/diff";

const MARK: Record<NonNullable<Part["mark"]>, { label: string; swatch: string }> = {
  added: { label: "New in this change", swatch: "bg-diff-add border-success" },
  changed: { label: "Changed", swatch: "bg-accent border-primary" },
  removed: { label: "Removed", swatch: "bg-diff-del border-danger border-dashed" },
};
const KIND: Record<Part["kind"], string> = {
  actor: "Participant",
  step: "Step",
  note: "Note",
  branch: "Branch",
  node: "Part",
  edge: "Link",
  state: "State",
  transition: "Transition",
  class: "Class",
  relation: "Relation",
  entity: "Entity",
  relationship: "Relationship",
};

// dim: a line shown for context around the ones the part links to.
type Row = { no: number | null; sign: " " | "+" | "-"; text: string; dim?: boolean };
// Lines shown either side of the ones a part links to at a commit.
const AROUND = 3;

// Coloured as the diff colours the same file, each side of a change as its own run.
function Code({ rows, path }: { rows: Row[]; path: string }) {
  const highlighter = useHighlighter();
  const segments = useMemo(
    () =>
      highlighter?.highlightSides(
        rows.map((row): [string, string] => [row.sign, row.text]),
        languageOf(path),
      ),
    [highlighter, rows, path],
  );
  return (
    <pre className="overflow-x-auto rounded-md border bg-card py-1 font-mono text-xs leading-5">
      {rows.map((row, at) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one excerpt never reorder
          key={at}
          className={cn(
            "flex min-w-max pr-3",
            row.sign === "+" && "bg-diff-add",
            row.sign === "-" && "bg-diff-del",
            row.dim && "opacity-50",
          )}
        >
          <span className="w-12 shrink-0 select-none pr-2 text-right text-muted-foreground">{row.no ?? ""}</span>
          <span className="w-4 shrink-0 select-none text-muted-foreground">{row.sign.trim()}</span>
          <span className="whitespace-pre">
            <CodeText text={row.text} segments={segments?.[at]} />
          </span>
        </span>
      ))}
    </pre>
  );
}

function Where({ children, note, action }: { children: ReactNode; note?: string; action?: ReactNode }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground text-xs">
      <span className="min-w-0 break-all font-mono text-foreground">{children}</span>
      {note && <span>{note}</span>}
      {action && <span className="ml-auto">{action}</span>}
    </p>
  );
}

function HunkCode({ layer, layers, target, label }: { layer: Layer; layers: Layer[]; target: HunkTarget; label: string }) {
  const goTo = useViewStore(state => state.goTo);
  const [, other, id = ""] = /^(?:(\d+):)?(.+)$/.exec(target.hunk) ?? [];
  const home = other ? layers.find(candidate => candidate.id === Number(other)) : layer;
  const file = home?.files.find(candidate => id === candidate.id || id.startsWith(`${candidate.id}h`));
  const hunk = file?.hunks.find(candidate => candidate.id === id);
  if (!home || !file) {
    return <Where note="is no longer in the diff">{target.hunk}</Where>;
  }
  const open = (
    <button type="button" className="hit cursor-pointer text-primary hover:underline" onClick={() => goTo(layer.id, target.hunk)}>
      Open in the diff
    </button>
  );
  if (!hunk) {
    return (
      <Where note={other ? `in #${other}` : undefined} action={open}>
        {file.path}
      </Where>
    );
  }
  return (
    <div className="grid gap-1">
      <Where note={other ? `in #${other}` : "changed here"} action={open}>
        {file.path}
      </Where>
      <HunkLines path={file.path} lines={hunk.lines} label={label} />
    </div>
  );
}

function HunkLines({ path, lines, label }: { path: string; lines: HunkLine[]; label: string }) {
  const first = useMemo(() => excerptStart(lines, label), [lines, label]);
  const rows = useMemo(
    () => lines.slice(first, first + HUNK_LINES).map(([sign, oldNo, newNo, text]): Row => ({ sign, no: newNo ?? oldNo, text })),
    [lines, first],
  );
  const left = lines.length - first - rows.length;
  return (
    <>
      <Code path={path} rows={rows} />
      {left > 0 && <p className="text-muted-foreground text-xs">and {left} more lines of this hunk</p>}
    </>
  );
}

function LinesCode({ layer, target }: { layer: Layer; target: LinesTarget }) {
  const [from, to] = target.lines;
  const { data, error, isPending } = useSource(layer.id, { ...target, lines: [Math.max(1, from - AROUND), to + AROUND] });
  const where = from === to ? `${target.path}:${from}` : `${target.path}:${from}-${to}`;
  // Lines linked at a commit can still be ones this change adds, as every line of a new file is.
  const added =
    !target.repo &&
    layer.files.some(
      file =>
        file.path === target.path &&
        file.hunks.some(hunk => hunk.lines.some(([sign, , line]) => sign === "+" && line !== null && line >= from && line <= to)),
    );
  const note = `${target.repo ? `in ${target.repo}, ` : ""}${added ? "changed here" : "not changed here"}, at ${target.sha.slice(0, 7)}`;
  const refused = error instanceof HTTPError && error.response.status === 403;
  const rows = useMemo(
    () => data?.lines.map((text, at): Row => ({ sign: " ", no: data.from + at, text, dim: data.from + at < from || data.from + at > to })),
    [data, from, to],
  );
  return (
    <div className="grid gap-1">
      <Where note={note}>{where}</Where>
      {rows && <Code path={target.path} rows={rows} />}
      {isPending && <p className="text-muted-foreground text-xs">Loading the code…</p>}
      {error && (
        <p className="text-muted-foreground text-xs" role="status">
          {refused ? `This code is in ${target.repo ?? "a repo"}, which you don't have access to.` : "This code couldn't be loaded."}
        </p>
      )}
    </div>
  );
}

const TargetCode = ({ layer, layers, target, label }: { layer: Layer; layers: Layer[]; target: Target; label: string }) =>
  "hunk" in target ? <HunkCode layer={layer} layers={layers} target={target} label={label} /> : <LinesCode layer={layer} target={target} />;

// What a picked part of a diagram is, the code it stands for, and where to leave a note on it for Claude.
export function PartPanel({
  layer,
  layers,
  index,
  part,
  stale,
  fold,
  onClose,
  className,
  card,
}: {
  layer: Layer;
  layers: Layer[];
  index: number;
  part: Part;
  // Its linked code has changed in the checkout since the diagram was drawn.
  stale?: boolean;
  // For a branch with steps in it: whether it is folded, and what folds it.
  fold?: { folded: boolean; toggle: () => void };
  onClose: () => void;
  className?: string;
  // In a diagram's card the panel floats beside the part: while only hovered it shows the first two links, and once
  // pinned all of them and a way to close it. The question box is at its foot either way.
  card?: { pinned: boolean };
}) {
  // A phone's card has no height for the box as well as the code, so there it is a button that opens one.
  const box = !usePhone() && card !== undefined;
  const links = card && !card.pinned ? part.code.slice(0, 2) : part.code;
  return (
    <section
      aria-label={`${KIND[part.kind]}: ${part.title}`}
      data-part-panel={part.id}
      className={cn("grid content-start gap-3 text-sm", card ? "p-3" : "rounded-lg border bg-muted/40 p-3", className)}
    >
      <header className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-1">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
            {KIND[part.kind]}
            {part.repo && <span className="font-mono">{part.repo}</span>}
            {part.mark && (
              <span className="flex items-center gap-1.5">
                <span aria-hidden className={cn("size-3 rounded-sm border-2", MARK[part.mark].swatch)} />
                {MARK[part.mark].label}
              </span>
            )}
          </p>
          <h4 className="font-medium">{part.title}</h4>
        </div>
        {(!card || card.pinned) && (
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="hit grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        )}
      </header>
      {part.explain && <p>{part.explain}</p>}
      {part.edited && (
        <p className="text-xs">
          <span className="font-medium">Edited since the diagram was last built and checked:</span> {part.edited}
        </p>
      )}
      {stale && (
        <p className="text-xs" role="status">
          <span className="font-medium">The checkout has changed this code since the diagram was drawn.</span> What it shows may no longer
          be what the code does: open the diff to see the change, or ask Claude to bring the diagram up to date.
        </p>
      )}
      {links.map((target, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a part's targets are a fixed list
        <TargetCode key={at} layer={layer} layers={layers} target={target} label={part.title} />
      ))}
      {links.length < part.code.length && (
        <p className="text-muted-foreground text-xs">and {part.code.length - links.length} more, once it is pinned with a click</p>
      )}
      {part.code.length === 0 && <p className="text-muted-foreground text-xs">No code is linked to this.</p>}
      {box && (
        <div className="sticky bottom-0 -mx-3 -mb-3 border-t bg-popover">
          <Composer anchor={{ kind: "diagram", layer: layer.id, index, part: part.id }} bare autoFocus={false} />
        </div>
      )}
      <footer className={cn("flex flex-wrap items-center gap-4", box && !fold && "hidden")}>
        {!box && <AskClaude anchor={{ kind: "diagram", layer: layer.id, index, part: part.id }} label="Ask Claude about this" />}
        {fold && (
          <button
            type="button"
            onClick={fold.toggle}
            className="inline-flex cursor-pointer items-center gap-1 text-muted-foreground text-xs hover:text-primary"
          >
            {fold.folded ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
            {fold.folded ? "Unfold this branch" : "Fold this branch"}
          </button>
        )}
      </footer>
    </section>
  );
}
