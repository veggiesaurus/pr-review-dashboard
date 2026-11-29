import { Workflow } from "lucide-react";
import { useMemo } from "react";

import { partsByHunk } from "shared/diagram";
import type { Layer } from "shared/payload";
import { jumpTo } from "src/components/chat/notes";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "src/components/ui/dropdown-menu";
import { cn } from "src/utils/cn";

const BUTTON = "inline-flex shrink-0 cursor-pointer items-center gap-1 text-muted-foreground text-xs hover:text-primary";

// From a hunk to the diagram parts that stand for it: one goes straight there, several offer a list.
export function DiagramLinks({ layer, hunk, className }: { layer: Layer; hunk: string; className?: string }) {
  const parts = useMemo(() => partsByHunk(layer), [layer]).get(hunk);
  if (!parts?.length) {
    return null;
  }
  const go = ({ index, part }: (typeof parts)[number]) => jumpTo({ kind: "diagram", layer: layer.id, index, part: part.id }, undefined);
  const label = `In ${parts.length === 1 ? "a diagram" : `diagrams, ${parts.length} parts`}`;
  const [only] = parts;
  if (parts.length === 1 && only) {
    return (
      <button
        type="button"
        className={cn(BUTTON, className)}
        aria-label={`${label}: ${only.part.title}`}
        title={only.part.title}
        onClick={() => go(only)}
      >
        <Workflow className="size-3.5" />
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(BUTTON, className)} aria-label={label} title={label}>
        <Workflow className="size-3.5" />
        {parts.length}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-w-[min(90vw,32rem)]">
        {parts.map(found => (
          <DropdownMenuItem key={`${found.index}:${found.part.id}`} onSelect={() => go(found)} className="grid gap-0.5">
            <span className="truncate">{found.part.title}</span>
            <span className="truncate text-muted-foreground text-xs">{layer.diagrams[found.index]?.title}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
