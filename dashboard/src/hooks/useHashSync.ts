import { useEffect } from "react";
import type { ReviewResponse } from "shared/payload";

import { isPhone } from "src/components/diff/hooks";
import { useViewStore } from "src/store/view.store";
import { formatHash, parseHash } from "src/utils/anchors";
import { defaultLayer } from "src/utils/payload";

// Set while the page follows the address, so that going back doesn't add entries of its own.
let following = false;

// The layer, the tab and the last file or line jumped to live in the hash, so a reload stays put and the address can be shared.
export function useHashSync(review: ReviewResponse | undefined) {
  useEffect(() => {
    if (!review) {
      return;
    }
    const { layer, setLayer, setTab, goTo, setReview } = useViewStore.getState();
    setReview(review);
    const ids = review.layers.map(l => l.id);
    if (layer !== null) {
      if (!ids.includes(layer)) {
        setLayer(defaultLayer(review));
      }
      return;
    }
    const hash = parseHash(location.hash);
    setLayer(hash.layer !== undefined && ids.includes(hash.layer) ? hash.layer : defaultLayer(review));
    if (hash.tab) {
      setTab(hash.tab);
    }
    if (hash.target) {
      goTo(hash.layer ?? null, hash.target, hash.section);
    }
  }, [review]);

  useEffect(
    () =>
      useViewStore.subscribe(({ layer, tab, anchor }) => {
        const hash = formatHash(layer ?? 0, tab, anchor);
        if (layer !== null && !following && location.hash !== hash) {
          try {
            // Each move is an entry, so Back returns to the layer, tab or file before it. The first one only names where the page opened.
            history[location.hash ? "pushState" : "replaceState"]({ visited: true }, "", hash);
          } catch {
            // History can be blocked; the view still changes.
          }
        }
      }),
    [],
  );

  useEffect(() => {
    const go = () => {
      const hash = parseHash(location.hash);
      const { setLayer, setTab, setAnchor, goTo, review } = useViewStore.getState();
      // A layer this review doesn't hold would leave nothing to show.
      if (hash.layer !== undefined && !review?.layers.some(l => l.id === hash.layer)) {
        return;
      }
      if (hash.layer !== undefined) {
        setLayer(hash.layer);
      }
      if (hash.tab) {
        setTab(hash.tab);
      }
      // A phone puts a place it has been to back where it was left, rather than scrolling to the line or section.
      if (!hash.target || (history.state?.visited && isPhone())) {
        setAnchor(hash.target ?? null);
      } else {
        goTo(hash.layer ?? null, hash.target, hash.section);
      }
    };
    const follow = () => {
      following = true;
      go();
      following = false;
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
}
