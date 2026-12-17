import { ExternalLink } from "lucide-react";
import type { PrArtifact } from "shared/live";
import type { Layer } from "shared/payload";
import { GithubAvatar } from "src/components/links/Github";
import { Markdown } from "src/components/links/Markdown";
import { BLOCK, BLOCK_TITLE, BLOCKS, Summary } from "src/components/ui/disclosure";
import { useGithub } from "src/queries/live.query";
import { cn } from "src/utils/cn";
import { ago, fullDate } from "src/utils/dates";

const NEW_TAB = { target: "_blank", rel: "noreferrer" };

function Byline({ artifact, head }: { artifact: PrArtifact; head: string }) {
  const { author, updatedAt, commit } = artifact;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-normal text-muted-foreground text-xs">
      {author && (
        <span className="flex items-center gap-1.5">
          <GithubAvatar person={author} />
          {author.login}
        </span>
      )}
      {updatedAt && <span title={fullDate(updatedAt)}>{ago(updatedAt)}</span>}
      {commit && commit !== head && (
        <span className="text-warning">
          for <code className="font-mono">{commit.slice(0, 7)}</code>, not the latest commit
        </span>
      )}
    </span>
  );
}

// The reports attached to the PR on GitHub. A Markdown one opens here; an HTML one is someone else's page, so it opens there.
export function Artifacts({ layer }: { layer: Layer }) {
  const live = useGithub(layer.id, layer.capabilities.github).data;
  if (!live?.pr || live.artifacts.length === 0) {
    return null;
  }
  const head = live.pr.headSha;
  return (
    <section className="grid min-w-0 gap-2 sm:max-lg:order-2" aria-label="Artifacts">
      <h2 className="font-medium text-muted-foreground text-sm">Artifacts</h2>
      <div className={cn(BLOCKS, "shadow-xs")}>
        {live.artifacts.map(artifact =>
          artifact.body === null ? (
            <a
              key={artifact.number}
              href={artifact.url}
              {...NEW_TAB}
              className={cn("group/artifact flex items-start gap-1.5 px-3 py-2.5", BLOCK_TITLE)}
            >
              <ExternalLink aria-hidden className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" />
              <span className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                <span className="group-hover/artifact:underline">{artifact.name}</span>
                <Byline artifact={artifact} head={head} />
              </span>
            </a>
          ) : (
            <details key={artifact.number} className={BLOCK}>
              <Summary className={cn("items-start [&>svg]:mt-[3px]", BLOCK_TITLE)}>
                <span className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                  {artifact.name}
                  <Byline artifact={artifact} head={head} />
                </span>
              </Summary>
              <div className="mt-3 pl-5">
                {artifact.body.trim() ? (
                  <Markdown source={artifact.body} layer={layer.id} uploads />
                ) : (
                  <p className="text-muted-foreground text-sm">Nothing in it.</p>
                )}
                <a href={artifact.url} {...NEW_TAB} className="mt-3 inline-block text-primary text-sm hover:underline pointer-coarse:py-2">
                  Open on GitHub
                </a>
              </div>
            </details>
          ),
        )}
      </div>
    </section>
  );
}
