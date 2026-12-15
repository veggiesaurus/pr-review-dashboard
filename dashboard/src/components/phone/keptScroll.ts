import { useLayoutEffect, useRef } from "react";

// How far down each place on a phone was scrolled when the reader left it, by the place's name.
const kept = new Map<string, number>();
const HANDS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
let release: (() => void) | null = null;

// The next visit to a place starts at its top, as a step forward or a jump to a line in it should.
export const forgetScroll = (place: string) => kept.delete(place);

// Puts a place back where it was left. A diagram still being drawn makes the page too short for that at first, so this
// tries again as the page grows, until the reader moves for themselves or a few seconds pass.
export function restoreScroll(place: string) {
  release?.();
  const top = kept.get(place) ?? 0;
  window.scrollTo(0, top);
  if (window.scrollY >= top - 1) {
    return;
  }
  const stop = () => {
    watch.disconnect();
    clearTimeout(timer);
    for (const hand of HANDS) {
      window.removeEventListener(hand, stop, true);
    }
    release = null;
  };
  const watch = new ResizeObserver(() => {
    window.scrollTo(0, top);
    if (window.scrollY >= top - 1) {
      stop();
    }
  });
  const timer = setTimeout(stop, 4000);
  for (const hand of HANDS) {
    window.addEventListener(hand, stop, { capture: true, passive: true });
  }
  watch.observe(document.body);
  release = stop;
}

// Remembers how far down this place is scrolled, for as long as it is the one shown. null remembers nothing.
export function useKeptScroll(place: string | null) {
  const shown = useRef(place);
  useLayoutEffect(() => {
    shown.current = place;
  }, [place]);
  useLayoutEffect(() => {
    const note = () => {
      if (shown.current !== null && !release) {
        kept.set(shown.current, window.scrollY);
      }
    };
    window.addEventListener("scroll", note, { passive: true });
    return () => window.removeEventListener("scroll", note);
  }, []);
}
