import type { ReactNode } from "react";

import { useChatStore } from "src/components/chat/chat.store";
import { Button } from "src/components/ui/button";

export type SendKind = "chat" | "post";

const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const SEND_KEYS = MAC ? "⌘↵ or ⇧↵" : "Ctrl+Enter or Shift+Enter";

// What Send makes of a box's text: a message Claude acts on now, or with the tick off one posted for reviewers.
export const useSendKind = (): SendKind => (useChatStore(state => state.toClaude) ? "chat" : "post");

// The foot of a box: Send, which goes to Claude or to reviewers by a tick remembered in this browser, and Add to notes
// where the box can start a note. children sit on the left of the buttons.
export function SendControls({
  onSend,
  onNote,
  disabled,
  sendKeys = SEND_KEYS,
  children,
}: {
  onSend: (kind: SendKind) => void;
  onNote?: () => void;
  disabled: boolean;
  sendKeys?: string;
  children?: ReactNode;
}) {
  const toClaude = useChatStore(state => state.toClaude);
  const setToClaude = useChatStore(state => state.setToClaude);
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {children}
        {onNote && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={onNote}
            disabled={disabled}
            title="Kept as a draft until you send your notes"
          >
            Add to notes
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          onClick={() => onSend(toClaude ? "chat" : "post")}
          disabled={disabled}
          title={`${toClaude ? "Goes to Claude now" : "Everyone on the review sees it; Claude doesn't"} (${sendKeys})`}
        >
          Send
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-2 text-muted-foreground text-xs">
        <span>{toClaude ? "Claude acts on it now" : "Posted for reviewers; Claude doesn't see it"}</span>
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-foreground pointer-coarse:min-h-11">
          <input type="checkbox" checked={toClaude} onChange={event => setToClaude(event.target.checked)} className="accent-primary" />
          Send to Claude
        </label>
      </div>
    </div>
  );
}
