import { useMutation, useQuery } from "@tanstack/react-query";
import { tr } from "@/i18n/messages";
import { api, type Models, qc, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";

type DraftPatch = {
  dns?: Models["DNSOverride"];
  confirmDnsPolicy?: boolean;
  unifiedDelay?: boolean | null;
};

export function useProfileConfigSettings() {
  const { backend } = useApp();
  const queryKey = sourceQueryKey("profile-settings", backend);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      value(api.GET("/backends/{backend}/profile-settings", { ...sourceRequest(backend), signal })),
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const mutation = useMutation({
    mutationFn: (body: Models["ProfileSettingsChange"]) =>
      value(api.PATCH("/backends/{backend}/profile-settings", { ...sourceRequest(backend), body })),
    onSuccess: async (draft) => {
      await qc.cancelQueries({ queryKey });
      qc.setQueryData(queryKey, draft);
      void qc.invalidateQueries({ queryKey: sourceQueryKey("state", backend) });
      void qc.invalidateQueries({ queryKey: sourceQueryKey("enhancements", backend) });
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey });
    },
  });
  async function save(
    { dns, confirmDnsPolicy, unifiedDelay }: DraftPatch,
    version = query.data?.version,
  ) {
    if (!version) throw Error(tr("cfg.readDraftFirst"));
    await mutation.mutateAsync({
      version,
      dns,
      confirmDnsPolicy,
      unifiedDelay:
        unifiedDelay === undefined
          ? undefined
          : unifiedDelay === null
            ? "inherit"
            : unifiedDelay
              ? "enabled"
              : "disabled",
    });
  }
  return {
    draft: query.data,
    loading: query.isLoading,
    saving: mutation.isPending,
    error: query.error,
    save,
    retry: query.refetch,
  };
}
