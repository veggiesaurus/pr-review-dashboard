import { useMutation } from "@tanstack/react-query";

import { api } from "src/queries/api";

// Single-use links that let the user in, one for each address the page can be opened on.
export const useOwnerLink = () =>
  useMutation({ mutationFn: () => api.post("owner-link").json<{ links: { label: string; url: string }[] }>() });
