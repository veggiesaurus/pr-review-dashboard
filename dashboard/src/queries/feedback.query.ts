import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Message } from "shared/messages";
import type { FeedbackResponse, Miss, Rating } from "shared/reviews";

import { api } from "src/queries/api";
import { useIsOwner } from "src/queries/me.query";
import { useMessages } from "src/queries/messages.query";

const KEY = ["feedback"];

// How this review's repos' findings were rated and what their reviews missed. Only the owner rates or marks.
export const useFeedback = () => {
  const owner = useIsOwner();
  return useQuery({ queryKey: KEY, queryFn: () => api.get("feedback").json<FeedbackResponse>(), enabled: owner }).data;
};

// The miss marked on a thread, by the page's id or GitHub's.
export function useMiss(source: string): Miss | undefined {
  return useFeedback()?.misses.find(miss => miss.source === source);
}

function useFeedbackMutation<Input, Output>(mutationFn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () =>
      Promise.all([queryClient.invalidateQueries({ queryKey: KEY }), queryClient.invalidateQueries({ queryKey: ["messages"] })]),
  });
}

export const useRateFinding = () =>
  useFeedbackMutation(({ id, ...body }: { id: string; rating: Rating | null; why?: string }) =>
    api.post(`findings/${id}/rating`, { json: body }).json<Message>(),
  );

export type MissRequest =
  | { thread: string }
  | { layer: number; github: { id: string; path: string; line: number | null; text: string; author: string | null; url: string | null } };

export const useMarkMiss = () => useFeedbackMutation((request: MissRequest) => api.post("misses", { json: request }).json<Miss>());

export const useUnmarkMiss = () => useFeedbackMutation((source: string) => api.delete(`misses/${encodeURIComponent(source)}`).json());

export const useSuggestReviewMd = () =>
  useFeedbackMutation((layer: number) => api.post("feedback/suggest", { json: { layer } }).json<Message>());

// Whether a review of this PR was asked for, so there was one to miss what people flag on it.
export const useReviewed = (layer: number | undefined) =>
  useMessages().data?.some(m => m.review && m.from === "user" && !m.replyTo && "layer" in m.anchor && m.anchor.layer === layer) ?? false;
