import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { cn } from "src/utils/cn";

// A column's edge, on the side given: drag it, or use the arrow keys, to set the column's width; a double click puts
// it back. width is null until dragged, for the width the layout gives it.
export function Resizer({
  label,
  side,
  width,
  setWidth,
  min,
  max,
}: {
  label: string;
  side: "left" | "right";
  width: number | null;
  setWidth: (width: number | null) => void;
  min: number;
  max: () => number;
}) {
  const from = useRef<{ x: number; width: number } | null>(null);
  const edge = useRef<HTMLDivElement>(null);
  const current = () => edge.current?.parentElement?.offsetWidth ?? min;
  const clamp = (value: number) => Math.max(min, Math.min(max(), value));
  // Dragging away from the column widens it.
  const sign = side === "right" ? 1 : -1;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a splitter takes focus and the arrow keys, which an hr can't
    <div
      ref={edge}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width ?? current()}
      aria-valuemin={min}
      aria-valuemax={Math.round(max())}
      tabIndex={0}
      title="Drag to resize; double-click to reset"
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, width: current() };
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        if (from.current) {
          setWidth(clamp(from.current.width + sign * (event.clientX - from.current.x)));
        }
      }}
      onPointerUp={() => {
        from.current = null;
      }}
      onDoubleClick={() => setWidth(null)}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          setWidth(clamp(current() + (event.key === "ArrowRight" ? 16 : -16) * sign));
        }
      }}
      className={cn(
        "absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:transition-colors hover:after:bg-primary focus-visible:outline-none focus-visible:after:bg-primary",
        side === "right" ? "-right-1" : "-left-1",
      )}
    />
  );
}
