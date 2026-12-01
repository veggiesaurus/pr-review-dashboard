import { type TouchEvent, useRef, useState } from "react";

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// How far left a row must be dragged, as a share of its width, before letting go puts it away.
export const AWAY = 0.4;

// A row dragged left on a touch screen, as mail apps do: let go past AWAY of its width, or flicked, it is put away,
// else it springs back. Touch only, so a mouse still just clicks; without onAway it doesn't move.
export function useSwipeAway(onAway: (() => void) | null) {
  const start = useRef<{ x: number; y: number; at: number; width: number; axis: "x" | "y" | null } | null>(null);
  const dragged = useRef(false);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const past = (shift: number) => start.current !== null && -shift > start.current.width * AWAY;

  const handlers = {
    onTouchStart: (event: TouchEvent<HTMLElement>) => {
      const touch = event.touches[0];
      dragged.current = false;
      start.current =
        onAway && touch && event.touches.length === 1
          ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp, width: event.currentTarget.offsetWidth, axis: null }
          : null;
    },
    onTouchMove: (event: TouchEvent<HTMLElement>) => {
      const from = start.current;
      const touch = event.touches[0];
      if (!from || !touch) {
        return;
      }
      const shift = touch.clientX - from.x;
      // The first few pixels decide whether this is a drag or a scroll down the list.
      if (from.axis === null && (Math.abs(shift) > 8 || Math.abs(touch.clientY - from.y) > 8)) {
        from.axis = Math.abs(shift) > Math.abs(touch.clientY - from.y) ? "x" : "y";
      }
      if (from.axis === "x") {
        dragged.current = true;
        setDragging(true);
        // Rightwards there is nothing to uncover, so it only gives a little.
        setDx(shift < 0 ? shift : shift / 6);
      }
    },
    onTouchEnd: (event: TouchEvent<HTMLElement>) => {
      const from = start.current;
      const touch = event.changedTouches[0];
      setDragging(false);
      if (!from || !touch || from.axis !== "x") {
        start.current = null;
        return;
      }
      const shift = touch.clientX - from.x;
      const flick = shift < -40 && -shift / Math.max(1, event.timeStamp - from.at) > 0.5;
      if (past(shift) || flick) {
        setDx(-from.width);
        window.setTimeout(() => onAway?.(), still() ? 0 : 200);
      } else {
        setDx(0);
      }
      start.current = null;
    },
    onTouchCancel: () => {
      start.current = null;
      setDragging(false);
      setDx(0);
    },
    // A drag ends without the click a tap would make.
    onClickCapture: (event: React.MouseEvent) => {
      if (dragged.current) {
        event.preventDefault();
        event.stopPropagation();
        dragged.current = false;
      }
    },
  };
  const style =
    dx === 0 && !dragging
      ? undefined
      : { transform: `translateX(${dx}px)`, transition: dragging || still() ? "none" : "transform var(--motion-base) var(--motion-ease)" };
  return {
    handlers,
    style,
    shift: dx,
    // Past the point where letting go puts it away, which the row shows so the user knows before lifting the finger.
    armed: dragging ? past(dx) : dx < 0,
    reset: () => setDx(0),
  };
}
