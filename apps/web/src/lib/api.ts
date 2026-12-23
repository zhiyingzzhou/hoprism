import { api, type components } from "@hoprism/contract";
import { QueryClient, replaceEqualDeep } from "@tanstack/react-query";
import { tr } from "../i18n/messages.ts";

function hasOwnProtoKey(value: unknown, seen = new Set<unknown>()): boolean {
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasOwnProtoKey(item, seen));
  }
  if (Object.hasOwn(value, "__proto__")) return true;
  return Object.values(value).some((item) => hasOwnProtoKey(item, seen));
}

export function preserveProtoStructuralSharing<T>(previous: T | undefined, next: T): T {
  return hasOwnProtoKey(next) ? next : replaceEqualDeep(previous, next);
}

export { api };
export type Models = components["schemas"];
export type Backend = Models["Backend"];
export type SessionUser = Models["SessionUser"];
export type UserRecord = Models["UserRecord"];
export type BackendPermission = Models["BackendPermission"];
export const qc = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 3000, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
});

export class ApiError extends Error {
  constructor(
    message: string,
    readonly source?: Models["SourceFailure"],
    readonly controller?: Models["ControllerFailure"],
    readonly status?: number,
    readonly field?: string,
    readonly code?: string,
    readonly instance?: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export async function value<T>(
  request: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const res = await request;
  if (!res.response.ok) {
    const problem = res.error as (Models["Problem"] & { message?: string }) | undefined;
    throw new ApiError(
      problem?.code === "FORBIDDEN"
        ? tr("auth.origin")
        : problem?.detail || problem?.title || problem?.message || `HTTP ${res.response.status}`,
      problem?.source,
      problem?.controller,
      res.response.status,
      problem?.field,
      problem?.code,
      problem?.instance,
      Number(res.response.headers.get("Retry-After")) || undefined,
    );
  }
  return res.data as T;
}
