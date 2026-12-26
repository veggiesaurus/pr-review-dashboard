import type { Message } from "shared/messages";
import type { Tried } from "shared/tries";

import { Screenshots } from "src/components/chat/Screenshots";
import { MessageText } from "src/components/links/Markdown";
import { Badge, type Tone } from "src/components/ui/badge";
import { Summary } from "src/components/ui/disclosure";

const TRIED_LABEL: Record<Tried, string> = {
  passed: "Claude tried it: passed",
  failed: "Claude tried it: failed",
  blocked: "Claude couldn't try it",
};
// The same outcomes, for Claude's answer to Run rather than to a step.
const RAN_LABEL: Record<Tried, string> = {
  passed: "Claude ran it: working",
  failed: "Claude ran it: not working",
  blocked: "Claude couldn't run it",
};
const TRIED_TONE: Record<Tried, Tone> = { passed: "success", failed: "danger", blocked: "outline" };

// How a step Claude tried, or the app it ran, went, as a badge. old is for one from before the head on show, which says
// nothing of the code as it is now.
export function TriedBadge({ outcome, ran, old }: { outcome: Tried; ran?: boolean; old?: boolean }) {
  return (
    <Badge tone={old ? "outline" : TRIED_TONE[outcome]}>
      {(ran ? RAN_LABEL : TRIED_LABEL)[outcome]}
      {old && ", before the latest changes"}
    </Badge>
  );
}

// What Claude found when it tried a step: how it went, then what it did, folded unless open says otherwise.
// head is the head on show, so an answer from an earlier one says it is.
export function TriedAnswer({
  answer,
  layer,
  head,
  open,
  ran,
}: {
  answer: Message;
  layer: number;
  head: string;
  open?: boolean;
  ran?: boolean;
}) {
  if (!answer.tried) {
    return null;
  }
  const { outcome } = answer.tried;
  return (
    <details data-tried={outcome} open={open} className="mt-1">
      <Summary>
        <TriedBadge outcome={outcome} ran={ran} />
        {answer.tried.head !== head && <span className="text-muted-foreground">before the latest changes</span>}
      </Summary>
      <div className="mt-1.5 grid gap-2 border-l-2 pl-3">
        <MessageText text={answer.text} layer={layer} />
        <Screenshots ids={answer.images} large />
      </div>
    </details>
  );
}
