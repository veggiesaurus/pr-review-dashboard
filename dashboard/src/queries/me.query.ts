import { useQuery } from "@tanstack/react-query";
import type { Me } from "shared/messages";

import { api } from "src/queries/api";

export const useMe = () =>
  useQuery({ queryKey: ["me"], queryFn: () => api.get("me").json<Me>(), staleTime: Number.POSITIVE_INFINITY }).data;
