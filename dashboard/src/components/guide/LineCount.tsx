import type { Category, LineCount as Count } from "shared/payload";

import { plural } from "src/components/guide/visible";
import { useLayer } from "src/queries/review.query";
import { cn } from "src/utils/cn";

const NAMES: Record<Category, string> = {
  implementation: "Implementation",
  test: "Tests",
  docs: "Documentation",
  generated: "Generated",
  lockfile: "Lock files",
  "agent-guidance": "Agent guidance",
  localization: "Localization",
  assets: "Assets",
};

// The template's counts: only the sides that changed, or ±0.
export function Counts({ add, del }: Count) {
  return (
    <span className="whitespace-nowrap font-mono text-[12.5px] tabular-nums">
      {add > 0 && <span className="text-success">+{add}</span>}
      {add > 0 && del > 0 && " "}
      {del > 0 && <span className="text-danger">−{del}</span>}
      {add === 0 && del === 0 && <span>±0</span>}
    </span>
  );
}

// The headline: implementation lines without formatting noise, like Linear's. (*) opens every category and the total.
// Lines changed by kind of file, with the formatting and moved lines the size chip leaves out.
export function LineCountTable({ layer }: { layer: number }) {
  const shown = useLayer(layer);
  if (!shown) {
    return null;
  }
  const { stats } = shown;
  const rows = (Object.entries(stats.categories) as [Category, Count & { files: number }][]).sort(([a], [b]) =>
    a === "implementation" ? -1 : b === "implementation" ? 1 : 0,
  );
  const files = "whitespace-nowrap py-0.5 pl-4 text-muted-foreground text-xs";
  return (
    <div>
      <table className="w-full border-collapse text-sm">
        <tbody>
          {rows.map(([category, count]) => (
            // Implementation is the count that matters; the rest are context.
            <tr key={category} className={category === "implementation" ? "font-semibold" : "text-muted-foreground"}>
              <td className="py-0.5">{NAMES[category] ?? category}</td>
              <td className={files}>{plural(count.files, "file")}</td>
              <td className="py-0.5 pl-4 text-right">
                <Counts add={count.add} del={count.del} />
              </td>
            </tr>
          ))}
          {(stats.noise.add > 0 || stats.noise.del > 0) && (
            <tr className="text-muted-foreground">
              <td className="py-0.5" colSpan={2}>
                Formatting only
              </td>
              <td className="py-0.5 pl-4 text-right">
                <Counts add={stats.noise.add} del={stats.noise.del} />
              </td>
            </tr>
          )}
          <tr className="border-t text-muted-foreground">
            <td className="pt-1.5">Total</td>
            <td className={cn(files, "pt-1.5")}>{plural(stats.total.files, "file")}</td>
            <td className="pt-1.5 pl-4 text-right">
              <Counts add={stats.total.add} del={stats.total.del} />
            </td>
          </tr>
        </tbody>
      </table>
      {stats.moved > 0 && <p className="mt-2 text-muted-foreground text-xs">{plural(stats.moved, "added line")} only moved.</p>}
      {!!stats.skipped && (
        <p className="mt-2 text-muted-foreground text-xs">
          The size chip counts {plural(stats.skipped, "line")} fewer: moved code counts once, and a long deleted file by its opening lines.
        </p>
      )}
    </div>
  );
}
