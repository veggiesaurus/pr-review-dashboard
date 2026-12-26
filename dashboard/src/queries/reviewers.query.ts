import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReviewersInfo } from "shared/reviews";

import { api } from "src/queries/api";

// Which reviewers this machine has, and what each review running in the background is doing.
export const useReviewers = () => useQuery({ queryKey: ["reviewers"], queryFn: () => api.get("reviewers").json<ReviewersInfo>() }).data;

export const useReviewRun = (n: number | undefined) => useReviewers()?.running.find(run => run.n === n);

export function useCancelReview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (n: number) => api.post(`reviews/${n}/cancel`).json(),
    // One that has just finished can't be cancelled; what became of it is in the messages.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["reviewers"] });
      void queryClient.invalidateQueries({ queryKey: ["messages"] });
    },
  });
}
