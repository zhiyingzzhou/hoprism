import { useQuery } from "@tanstack/react-query";
import { api, type Models, qc, value } from "../api";

export const SYSTEM_UPDATE_QUERY_KEY = ["system-update"] as const;
export const SYSTEM_UPDATE_STATUS_QUERY_KEY = ["system-update-status"] as const;

export function useSystemUpdate(enabled = true) {
  return useQuery<Models["SystemUpdateInfo"]>({
    queryKey: SYSTEM_UPDATE_QUERY_KEY,
    enabled,
    staleTime: ({ state }) => (state.data?.checkSucceeded === false ? 30_000 : 10 * 60_000),
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => value(api.GET("/system/update", { signal })),
  });
}

export async function recheckSystemUpdate(
  signal?: AbortSignal,
): Promise<Models["SystemUpdateInfo"]> {
  const res = await value(
    api.GET("/system/update", {
      params: { query: { force: true } },
      signal,
    }),
  );
  qc.setQueryData(SYSTEM_UPDATE_QUERY_KEY, res);
  return res;
}

export function useSystemUpdateStatus(enabled = true, fastPoll = false) {
  return useQuery<Models["SystemUpdateStatus"]>({
    queryKey: SYSTEM_UPDATE_STATUS_QUERY_KEY,
    enabled,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      if (fastPoll || query.state.data?.operation?.status === "running") return 1000;
      return false;
    },
    queryFn: ({ signal }) => value(api.GET("/system/update/status", { signal })),
  });
}

export async function startSystemUpdate(
  signal?: AbortSignal,
): Promise<Models["SystemUpdateStatus"]> {
  const res = await value(api.POST("/system/update", { signal }));
  qc.setQueryData(SYSTEM_UPDATE_STATUS_QUERY_KEY, res);
  return res;
}

export async function rollbackSystemUpdate(
  version: string,
  signal?: AbortSignal,
): Promise<Models["SystemUpdateStatus"]> {
  const res = await value(
    api.POST("/system/update/rollback", {
      body: { version },
      signal,
    }),
  );
  qc.setQueryData(SYSTEM_UPDATE_STATUS_QUERY_KEY, res);
  return res;
}

export function restartSystemForUpdate(
  signal: AbortSignal,
): Promise<Models["SystemUpdateRestartResponse"]> {
  return value(api.POST("/system/update/restart", { signal }));
}
