import type { ReactNode } from "react";

import { Button } from "src/components/ui/button";

const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const SEND_KEYS = MAC ? "⌘↵ or ⇧↵" : "Ctrl+Enter or Shift+Enter";

// The foot of a box: Send, which goes to Claude now. children sit on the left of the button.
export function SendControls({
  onSend,
  disabled,
  sendKeys = SEND_KEYS,
  children,
}: {
  onSend: () => void;
  disabled: boolean;
  sendKeys?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {children}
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
