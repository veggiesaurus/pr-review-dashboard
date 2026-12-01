import { Popover } from "radix-ui";
import { type FocusEvent, type PointerEvent, type ReactNode, type RefObject, useMemo, useRef, useState } from "react";

// How long the pointer rests on a part before its card opens, and how long the card stays once the pointer leaves.
const OPEN_MS = 200;
const CLOSE_MS = 150;

const partOf = (target: EventTarget) =>
  target instanceof Element ? (target.closest("[data-part]")?.getAttribute("data-part") ?? null) : null;

// The part under the pointer or the keyboard in a diagram's card, while none is pinned. handlers go on what holds the
// drawing. A touch has no hover, so a tap pins instead, through the drawing's own click.
export function useHoverPart(pinned: string | null, off: boolean) {
  const [hover, setHover] = useState<string | null>(null);
  const timer = useRef(0);
  const idle = off || pinned !== null;
  const later = (then: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(then, ms);
  };
  const leave = () => {
    if (!idle) {
      later(() => setHover(null), CLOSE_MS);
    }
  };
  return {
    hover: idle ? null : hover,
    keep: () => window.clearTimeout(timer.current),
    leave,
    clear: () => {
      window.clearTimeout(timer.current);
      setHover(null);
    },
    handlers: {
      onPointerOver: (event: PointerEvent) => {
        const id = partOf(event.target);
        if (idle || event.pointerType === "touch" || !id) {
          return;
        }
        // From one part to the next while a card is open it moves at once; the first waits a moment.
        if (hover) {
          window.clearTimeout(timer.current);
          setHover(id);
        } else {
          later(() => setHover(id), OPEN_MS);
        }
      },
      onPointerOut: (event: PointerEvent) => {
        if (partOf(event.target)) {
          leave();
        }
      },
      onFocus: (event: FocusEvent) => {
        const id = partOf(event.target);
        if (!idle && id) {
          window.clearTimeout(timer.current);
          setHover(id);
        }
      },
      onBlur: leave,
    },
  };
}

// Everything drawn for a part, as one box, for the card to sit beside.
function box(root: HTMLElement | null, id: string | null) {
  const rects = id ? [...(root?.querySelectorAll(`[data-part="${CSS.escape(id)}"]`) ?? [])].map(el => el.getBoundingClientRect()) : [];
  if (!rects.length) {
    return new DOMRect();
  }
  const left = Math.min(...rects.map(r => r.left));
  const top = Math.min(...rects.map(r => r.top));
  return new DOMRect(left, top, Math.max(...rects.map(r => r.right)) - left, Math.max(...rects.map(r => r.bottom)) - top);
}

// The card a part shows in beside it, which follows the part as the page scrolls. It isn't in a portal, so it stays
// with its diagram for the keyboard and for tests. A click outside leaves it; the drawing decides what closes it.
export function PartCard({
  root,
  id,
  onClose,
  onEnter,
  onLeave,
  onPin,
  children,
}: {
  root: RefObject<HTMLElement | null>;
  id: string | null;
  onClose: () => void;
  onEnter: () => void;
  onLeave: () => void;
  onPin: () => void;
  children: ReactNode;
}) {
  const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => box(root.current, id) } }), [root, id]);
  return (
    <Popover.Root open={id !== null} onOpenChange={open => !open && onClose()} modal={false}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Content
        side="bottom"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => event.preventDefault()}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
        onFocusCapture={onPin}
        data-part-card={id ?? undefined}
        className="z-40 max-h-[min(75vh,var(--radix-popover-content-available-height))] w-[32rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-lg border bg-popover font-sans text-popover-foreground shadow-lg outline-hidden"
      >
        {children}
      </Popover.Content>
    </Popover.Root>
  );
}
