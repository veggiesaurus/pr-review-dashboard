import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CommentResult,
  CommentsResponse,
  LineCommentRequest,
  PostPreview,
  PostRequest,
  PostResult,
  PreviewRequest,
} from "shared/comments";

import { api } from "src/queries/api";

// The pull request's own review threads, read by the server through gh and kept a minute.
export const useComments = (layer: number, enabled: boolean) =>
  useQuery({
    queryKey: ["comments", layer],
    queryFn: () => api.get(`layers/${layer}/comments`).json<CommentsResponse>(),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

export const usePreviewReview = (layer: number) =>
  useMutation({
    mutationFn: (request: PreviewRequest) => api.post(`layers/${layer}/comments/preview`, { json: request }).json<PostPreview>(),
  });

export function usePostReview(layer: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: PostRequest) => api.post(`layers/${layer}/comments/post`, { json: request, timeout: 45_000 }).json<PostResult>(),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["messages"] });
      void queryClient.invalidateQueries({ queryKey: ["comments", layer] });
    },
  });
}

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
  useGithubWrite(layer, (body: string) =>
    api
      .post(`layers/${layer}/comments/threads/${encodeURIComponent(thread)}/reply`, { json: { body }, timeout: 45_000 })
      .json<CommentResult>(),
  );

export const useResolveOnGithub = (layer: number, thread: string) =>
  useGithubWrite(layer, (resolved: boolean) =>
    api.post(`layers/${layer}/comments/threads/${encodeURIComponent(thread)}/resolve`, { json: { resolved }, timeout: 45_000 }).json(),
  );
