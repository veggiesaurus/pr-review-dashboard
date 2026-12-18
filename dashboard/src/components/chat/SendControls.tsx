import type { ReactNode } from "react";

import { Button } from "src/components/ui/button";

const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const SEND_KEYS = MAC ? "⌘↵ or ⇧↵" : "Ctrl+Enter or Shift+Enter";

// The foot of a box: Send, which goes to Claude now, and Add to notes where the box can start a note. children sit on
// the left of the buttons.
export function SendControls({
  onSend,
  onNote,
  disabled,
  sendKeys = SEND_KEYS,
  children,
}: {
  onSend: () => void;
  onNote?: () => void;
  disabled: boolean;
  sendKeys?: string;
  children?: ReactNode;
}) {
  return (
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
        onClick={onSend}
        disabled={disabled}
        title={`Goes to Claude now (${sendKeys})`}
      >
        Send
      </Button>
    </div>
  );
}
