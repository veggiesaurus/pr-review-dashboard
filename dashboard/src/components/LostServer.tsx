import { Unplug } from "lucide-react";
import { useEffect, useState } from "react";

import { useChatStore } from "src/components/chat/chat.store";
import { cn } from "src/utils/cn";

// How long the connection can be gone before the page says so: the socket tries again within a few seconds, so a
// dropped connection or a laptop waking up is back before then.
const GRACE_MS = 5000;

// Says across the page that the server has gone. The page still shows the review, but nothing sent or ticked in it is
// kept, and a server started again has a new link, since the old one works once.
export function LostServer({ className }: { className?: string }) {
  const connected = useChatStore(state => state.connected);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (connected) {
      setLost(false);
      return;
    }
    const timer = setTimeout(() => setLost(true), GRACE_MS);
    return () => clearTimeout(timer);
  }, [connected]);
  if (!lost) {
    return null;
  }
  return (
    <div role="alert" className={cn("flex items-start gap-2 border-danger/30 bg-danger/10 text-danger-ink text-sm", className)}>
      <Unplug aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p>
        Lost the server, so nothing you send or tick here is kept. If it doesn't come back in a moment, ask Claude to open the dashboard
        again, and use the new link it gives you.
      </p>
    </div>
  );
}
