import { useQuery } from "@tanstack/react-query";
import type { Skill } from "shared/messages";

import { api } from "src/queries/api";

const NONE: Skill[] = [];

// The skills the session can run, for the `/` menu.
export function useSkills() {
  return (
    useQuery({
      queryKey: ["skills"],
      queryFn: () => api.get("skills").json<Skill[]>(),
      staleTime: Number.POSITIVE_INFINITY,
    }).data ?? NONE
  );
}
