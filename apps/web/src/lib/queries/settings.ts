import { onlineManager, useQuery } from "@tanstack/react-query";
import { api, type Backend, type Models, preserveProtoStructuralSharing, qc, value } from "../api";
import { resetClientSessionState, sourceQueryKey, sourceRequest } from "../backend-sources";

export function useSettings(enabled = true) {
  return useQuery({
    queryKey: ["settings"],
    enabled,
    refetchOnWindowFocus: "always",
    structuralSharing: preserveProtoStructuralSharing,
    queryFn: ({ signal }) => value(api.GET("/settings", { signal })),
  });
}

export function useWorkspace(enabled = true) {
  return useQuery({
    queryKey: ["workspace"],
    enabled,
    queryFn: ({ signal }) => value(api.GET("/workspace", { signal })),
  });
}

export async function updatePreferences(
  changes: Models["Preferences"],
  upload?: Omit<Models["GroupIconEdit"], "settings"> & Pick<Models["GroupIconUpload"], "file">,
) {
  const fields: Models["GroupIconUpload"] | undefined = upload && {
    edit: { backendId: upload.backendId, group: upload.group, settings: changes },
    file: upload.file,
  };
  await value(
    api.PATCH(
      "/settings",
      fields
        ? {
            body: fields,
            bodySerializer: () => {
              const form = new FormData();
              form.set("edit", JSON.stringify(fields.edit));
              form.set("file", fields.file);
              return form;
            },
          }
        : { body: changes },
    ),
  );
  await qc.invalidateQueries({ queryKey: ["settings"] });
}

export function useAuthSession() {
  return useQuery<Models["AuthSession"]>({
    queryKey: ["auth-session"],
    staleTime: 10_000,
    networkMode: "always",
    refetchOnReconnect: "always",
    refetchInterval: (query) => (query.state.status === "error" ? 5_000 : false),
    queryFn: async ({ signal }) => {
      const session = await value(api.GET("/auth/session", { signal }));
      onlineManager.setOnline(true);
      return session;
    },
  });
}

export async function setupAdmin(body: Models["AuthSetupRequest"]) {
  await value(api.POST("/auth/setup", { body }));
  await qc.cancelQueries({ queryKey: ["auth-session"] });
  return qc.fetchQuery({
    queryKey: ["auth-session"],
    staleTime: 0,
    queryFn: ({ signal }) => value(api.GET("/auth/session", { signal })),
  });
}

export async function loginPanel(username: string, password: string) {
  await value(api.POST("/auth/login", { body: { username, password } }));
  await qc.cancelQueries({ queryKey: ["auth-session"] });
  return qc.fetchQuery({
    queryKey: ["auth-session"],
    staleTime: 0,
    queryFn: ({ signal }) => value(api.GET("/auth/session", { signal })),
  });
}

export async function logoutPanel(all = false) {
  await value(api.POST("/auth/logout", all ? { params: { query: { all: true } } } : {}));
  resetClientSessionState();
}

export async function updateOwnProfile(displayName: string) {
  const user = await value(api.PATCH("/auth/profile", { body: { displayName } }));
  qc.setQueryData<Models["AuthSession"] | undefined>(["auth-session"], (prev) =>
    prev ? { ...prev, user } : prev,
  );
  await qc.invalidateQueries({ queryKey: ["auth-session"] });
  return user;
}

export async function changeOwnPassword(currentPassword: string, newPassword: string) {
  await value(api.POST("/auth/password", { body: { currentPassword, newPassword } }));
}

export function useUsers(enabled = true) {
  return useQuery({
    queryKey: ["users"],
    enabled,
    queryFn: ({ signal }) => value(api.GET("/users", { signal })),
  });
}

export async function createUser(body: Models["CreateUserRequest"]) {
  const created = await value(api.POST("/users", { body }));
  await qc.invalidateQueries({ queryKey: ["users"] });
  return created;
}

export async function updateUser(id: string, body: Models["UpdateUserRequest"]) {
  const updated = await value(api.PATCH("/users/{id}", { params: { path: { id } }, body }));
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["users"] }),
    qc.invalidateQueries({ queryKey: ["auth-session"] }),
  ]);
  return updated;
}

export async function deleteUser(id: string) {
  await value(api.DELETE("/users/{id}", { params: { path: { id } } }));
  await qc.invalidateQueries({ queryKey: ["users"] });
}

export async function resetUserPassword(id: string, password: string) {
  await value(
    api.POST("/users/{id}/reset-password", { params: { path: { id } }, body: { password } }),
  );
}

export async function revokeUserSessions(id: string) {
  await value(api.POST("/users/{id}/revoke-sessions", { params: { path: { id } } }));
}

export function useFleetOverview(enabled = true) {
  return useQuery({
    queryKey: ["fleet-overview"],
    enabled,
    refetchInterval: 30_000,
    queryFn: ({ signal }) => value(api.GET("/backends/overview", { signal })),
  });
}

export function useMetricsHistory(backend: Backend, range: "24h" | "7d" | "30d", enabled = true) {
  return useQuery({
    queryKey: sourceQueryKey("metrics-history", backend, range),
    enabled,
    refetchInterval: 60_000,
    queryFn: ({ signal }) =>
      value(
        api.GET("/backends/{backend}/metrics/history", {
          params: { ...sourceRequest(backend).params, query: { range } },
          signal,
        }),
      ),
  });
}

export function useAuditLogs(
  params: {
    limit?: number;
    action?: string;
    result?: "ok" | "error" | "denied" | "rate_limited" | "failed" | "up-to-date";
  },
  enabled = true,
) {
  return useQuery({
    queryKey: ["audit-logs", params],
    enabled,
    queryFn: ({ signal }) =>
      value(
        api.GET("/audit-logs", {
          params: {
            query: {
              limit: params.limit ?? 100,
              ...(params.action ? { action: params.action } : {}),
              ...(params.result ? { result: params.result } : {}),
            },
          },
          signal,
        }),
      ),
  });
}

export function useSystemInfo(enabled = true) {
  return useQuery({
    queryKey: ["system-info"],
    enabled,
    staleTime: 60_000,
    queryFn: ({ signal }) => value(api.GET("/system-info", { signal })),
  });
}

export function useWebhookSettings(enabled = true) {
  return useQuery({
    queryKey: ["webhook-settings"],
    enabled,
    queryFn: ({ signal }) => value(api.GET("/notifications/webhook", { signal })),
  });
}

export async function saveWebhookSettings(
  body: Models["WebhookSettingsInput"],
  signal?: AbortSignal,
) {
  const res = await value(api.PUT("/notifications/webhook", { body, signal }));
  await qc.invalidateQueries({ queryKey: ["webhook-settings"] });
  return res;
}

export function testWebhook(signal?: AbortSignal) {
  return value(api.POST("/notifications/webhook/test", { signal }));
}

export function useGeoIPStatus(enabled = true) {
  return useQuery({
    queryKey: ["geoip"],
    enabled,
    queryFn: ({ signal }) => value(api.GET("/geoip", { signal })),
  });
}

export async function updateGeoIP(body?: Models["GeoIPUpdateInput"], signal?: AbortSignal) {
  const res = await value(api.POST("/geoip/update", body ? { body, signal } : { signal }));
  qc.setQueryData(["geoip"], res);
  await qc.invalidateQueries({ queryKey: ["geoip"] });
  return res;
}

export async function uploadGeoIP(file: File, signal?: AbortSignal) {
  const payload: Models["GeoIPUpload"] = { file };
  const res = await value(
    api.POST("/geoip/upload", {
      signal,
      body: payload,
      bodySerializer: () => {
        const form = new FormData();
        form.set("file", payload.file);
        return form;
      },
    }),
  );
  qc.setQueryData(["geoip"], res);
  await qc.invalidateQueries({ queryKey: ["geoip"] });
  return res;
}

export async function resetGeoIP(signal?: AbortSignal) {
  const res = await value(api.DELETE("/geoip", { signal }));
  qc.setQueryData(["geoip"], res);
  await qc.invalidateQueries({ queryKey: ["geoip"] });
  return res;
}

export function lookupGeoIP(ip: string, signal?: AbortSignal) {
  return value(
    api.GET("/geoip/lookup", {
      params: { query: { ip } },
      signal,
    }),
  );
}
