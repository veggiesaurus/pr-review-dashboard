import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CommentResult,
  CommentsResponse,
  DraftRequest,
  IssueOption,
  LineCommentRequest,
  ReactRequest,
  SubmitReviewRequest,
  ThreadReplyRequest,
} from "shared/comments";

import { api } from "src/queries/api";
import { fetchGithub } from "src/queries/live.query";

// The pull request's own review threads, read by the server through gh and kept a minute.
export const useComments = (layer: number, enabled: boolean) =>
  useQuery({
    queryKey: ["comments", layer],
    queryFn: () => api.get(`layers/${layer}/comments`).json<CommentsResponse>(),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

// The repo's recent issues and pull requests, for # in the owner's boxes.
export const useIssueList = (layer: number | null, enabled: boolean) =>
  useQuery({
    queryKey: ["issues", layer],
    queryFn: () => api.get(`layers/${layer}/issues`).json<IssueOption[]>(),
    enabled: enabled && layer !== null,
    staleTime: 5 * 60_000,
    retry: false,
  }).data;

// One comment, reply or resolve straight to GitHub, then the threads read again so it shows under its line.
function useGithubWrite<T>(layer: number, send: (request: T) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["comments", layer] }),
  });
}

export const useCommentOnLine = (layer: number) =>
  useGithubWrite(layer, (request: LineCommentRequest) =>
    api.post(`layers/${layer}/comments/line`, { json: request, timeout: 45_000 }).json<CommentResult>(),
  );

export const useReplyOnGithub = (layer: number, thread: string) =>
  useGithubWrite(layer, (request: ThreadReplyRequest) =>
    api
      .post(`layers/${layer}/comments/threads/${encodeURIComponent(thread)}/reply`, { json: request, timeout: 45_000 })
      .json<CommentResult>(),
  );

// Rewords or takes out a comment of the draft review.
export const useEditDraft = (layer: number) =>
  useGithubWrite(layer, (request: DraftRequest) => api.post(`layers/${layer}/comments/drafts`, { json: request, timeout: 45_000 }).json());

// Submits or discards the draft review, then reads the PR's reviewers and decision again, which it may have changed.
export function useSubmitReview(layer: number) {
  const queryClient = useQueryClient();
  return useGithubWrite(layer, async (request: SubmitReviewRequest) => {
    await api.post(`layers/${layer}/comments/review`, { json: request, timeout: 45_000 }).json();
    if (request.action !== "discard") {
      void fetchGithub(layer, true).then(live => queryClient.setQueryData(["github", layer], live));
    }
  });
}

export const useReactOnGithub = (layer: number) =>
  useGithubWrite(layer, (request: ReactRequest) =>
    api.post(`layers/${layer}/comments/reactions`, { json: request, timeout: 45_000 }).json(),
  );

export const useResolveOnGithub = (layer: number, thread: string) =>
  useGithubWrite(layer, (resolved: boolean) =>
    api.post(`layers/${layer}/comments/threads/${encodeURIComponent(thread)}/resolve`, { json: { resolved }, timeout: 45_000 }).json(),
  );
