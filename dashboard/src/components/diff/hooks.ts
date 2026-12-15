import { type RefCallback, useCallback, useState, useSyncExternalStore } from "react";

type Highlighter = typeof import("src/utils/highlight");

let highlighter: Highlighter | null = null;
let loading = false;
const waiting = new Set<() => void>();

function subscribeHighlighter(changed: () => void) {
  waiting.add(changed);
  if (!loading) {
    loading = true;
    import("src/utils/highlight")
      .then(module => {
        highlighter = module;
        for (const notify of waiting) {
          notify();
        }
      })
      .catch(() => {
        // Without the grammars the diff stays plain text.
      });
  }
  return () => {
    waiting.delete(changed);
  };
}

// highlight.js and its grammars, or null until they have loaded.
export const useHighlighter = () => useSyncExternalStore(subscribeHighlighter, () => highlighter);

const WIDE = "(min-width: 861px)";

function subscribeWide(changed: () => void) {
  const query = matchMedia(WIDE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

// Split view needs the room; below 860px the page stays unified, as the template does.
export const useWide = () => useSyncExternalStore(subscribeWide, () => matchMedia(WIDE).matches);

// A phone on its side keeps the phone's layout: the tablet's leaves no height to read in, and the switch lost the place.
// It goes by the screen and not the window, which the keyboard of a small tablet shortens; iOS gives the same two sides
// either way up, so both are asked.
const ON_ITS_SIDE = "(max-width: 959px) and (pointer: coarse)";
const PHONE = `(max-width: 639px), ${ON_ITS_SIDE} and (max-device-width: 500px), ${ON_ITS_SIDE} and (max-device-height: 500px)`;

function subscribePhone(changed: () => void) {
  const query = matchMedia(PHONE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

export const isPhone = () => matchMedia(PHONE).matches;
export const usePhone = () => useSyncExternalStore(subscribePhone, isPhone);

const onNear = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | null = null;

function watch(element: Element, near: () => void) {
  observer ??= new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          onNear.get(entry.target)?.();
        }
      }
    },
    { rootMargin: "800px 0px" },
  );
  onNear.set(element, near);
  observer.observe(element);
  return () => {
    observer?.unobserve(element);
    onNear.delete(element);
  };
}

// True once the element has come within a screen or so of the viewport, and from then on: the expensive parts of a
// diff (highlighting, word marks) wait for it.
export function useNear<T extends Element>(): [RefCallback<T>, boolean] {
  const [near, setNear] = useState(false);
  const ref = useCallback(
    (element: T | null) => {
      if (!element || near) {
        return;
      }
      return watch(element, () => setNear(true));
    },
    [near],
  );
  return [ref, near];
}
