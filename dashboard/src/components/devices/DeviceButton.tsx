import { Check, Copy, MonitorSmartphone } from "lucide-react";
import { useState } from "react";

import { Button } from "src/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "src/components/ui/popover";
import { useOwnerLink } from "src/queries/devices.query";
import { errorText } from "src/queries/messages.mutation";
import { copyToClipboard } from "src/utils/clipboard";

function CopyLink({ label, url }: { label: string; url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <input
        readOnly
        value={url}
        aria-label={label}
        onFocus={event => event.currentTarget.select()}
        className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
      />
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          copyToClipboard(url).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

// The link the session gave opens once, so a phone or a second browser gets a link of its own from here.
export function DeviceButton() {
  const make = useOwnerLink();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          // The word is hidden on a phone, which would leave the button with no name.
          aria-label="Open on another device"
          className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full pointer-coarse:h-11 pointer-coarse:px-3 border border-transparent px-2 text-muted-foreground text-sm hover:border-border hover:bg-card hover:text-foreground focus-visible:border-border focus-visible:bg-card focus-visible:text-foreground data-[state=open]:border-border data-[state=open]:bg-card"
        >
          <MonitorSmartphone className="size-4" />
          <span className="max-[100rem]:hidden">Open elsewhere</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="grid w-96 gap-1.5">
        <h3 className="font-medium text-xs">Open on another device</h3>
        <p className="text-muted-foreground text-xs">Each link works once and lets that browser in as you, so keep it to yourself.</p>
        {make.data ? (
          <ul className="grid gap-2">
            {make.data.links.map(link => (
              <li key={link.url} className="grid gap-1 text-xs">
                {link.label}
                <CopyLink label={link.label} url={link.url} />
              </li>
            ))}
          </ul>
        ) : (
          <Button size="sm" variant="outline" className="w-fit" disabled={make.isPending} onClick={() => make.mutate()}>
            Make a link
          </Button>
        )}
        {make.isError && <p className="text-danger text-xs">{errorText(make.error)}</p>}
      </PopoverContent>
    </Popover>
  );
}
