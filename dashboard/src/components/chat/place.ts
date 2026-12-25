import type { ResolvedAnchor } from "shared/messages";
import type { ReviewResponse } from "shared/payload";

// One on the whole stack names no layer.
const isOn = (anchor: ResolvedAnchor, layer: number) => !("layer" in anchor) || anchor.layer === undefined || anchor.layer === layer;

// A thread's place in full, as the thread itself says it. The commit matters only once the pull request has moved past
// the one the thread was started on, so it is left off while its layer still shows that commit.
export function placeLabel(anchor: ResolvedAnchor, review: ReviewResponse | undefined) {
  const sha = anchor.loc?.match(/@([0-9a-f]*)$/)?.[1];
  const current = sha !== undefined && (review?.layers ?? []).some(layer => isOn(anchor, layer.id) && layer.meta.headSha?.startsWith(sha));
  return anchor.loc && current ? anchor.loc.slice(0, -(sha.length + 1)) : anchor.loc;
}
