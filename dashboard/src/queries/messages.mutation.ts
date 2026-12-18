import { useMutation, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";
import type { Message, NewMessage, SkillAction } from "shared/messages";
import type { DismissReason, ReviewEffort } from "shared/reviews";

import { api } from "src/queries/api";

function useMessagesMutation<Input, Output>(mutationFn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  return useMutation({ mutationFn, onSuccess: () => queryClient.invalidateQueries({ queryKey: ["messages"] }) });
}

// What the server said went wrong, or a plain sentence when it said nothing.
export function errorText(error: unknown, fallback = "That didn't work. Try again.") {
  if (error instanceof HTTPError && error.data && typeof error.data === "object" && "error" in error.data) {
    return String(error.data.error);
  }
  return fallback;
}

export const useAddMessage = () => useMessagesMutation((message: NewMessage) => api.post("messages", { json: message }).json<Message>());

export const useEditDraft = () =>
  useMessagesMutation(({ id, text }: { id: string; text: string }) => api.patch(`messages/${id}`, { json: { text } }).json<Message>());

export const useArchiveThread = () =>
  useMessagesMutation(({ id, ...body }: { id: string; archived: boolean; reason?: DismissReason }) =>
    api.post(`messages/${id}/archive`, { json: body }).json<Message>(),
  );

export const useMarkSeen = () => useMessagesMutation((id: string) => api.post(`messages/${id}/seen`).json<Message>());

// One PR by its layer, the whole stack, or a security review, which covers the whole stack.
export const useRequestReview = () =>
  useMessagesMutation((request: { layer: number; effort: ReviewEffort } | { stack: true; effort: ReviewEffort } | { security: true }) =>
    api.post("reviews", { json: request }).json<Message>(),
  );

// Simplify or Run on one PR, each a thread Claude answers.
export const useRequestAction = () =>
  useMessagesMutation((request: { layer: number; skill: SkillAction }) => api.post("actions", { json: request }).json<Message>());

export const useRequestTries = () =>
  useMessagesMutation((layer: number) => api.post("tries", { json: { layer } }).json<{ sent: number }>());

export const useArchiveReview = () => useMessagesMutation((n: number) => api.post(`reviews/${n}/archive`).json());

// On a review of the whole stack, layer keeps the fix to that layer's findings.
export const useFixRecommended = () =>
  useMessagesMutation(({ n, layer }: { n: number; layer?: number }) =>
    api.post(`reviews/${n}/fix`, { json: layer === undefined ? {} : { layer } }).json<{ sent: number }>(),
  );

export const useFixOpenNotes = () => useMessagesMutation<void, { sent: number }>(() => api.post("messages/fix").json());

export const useDeleteDraft = () => useMessagesMutation((id: string) => api.delete(`messages/${id}`).json());

export const useSendDrafts = () => useMessagesMutation<void, { sent: number; listening: boolean }>(() => api.post("messages/send").json());
