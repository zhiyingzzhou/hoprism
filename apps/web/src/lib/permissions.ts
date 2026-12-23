import type { Models } from "./api";
import { useApp } from "./queries/context";

export type SessionUser = Models["SessionUser"];
export type BackendPermission = Models["BackendPermission"];

export function isAdminUser(user?: SessionUser | null): boolean {
  return user?.role === "admin";
}

export function userBackendPermission(
  user: SessionUser | null | undefined,
  backendId: string | undefined,
): BackendPermission | null {
  if (!user || !backendId) return null;
  if (user.role === "admin") return "operate";
  if (user.backendScope === "all") return user.defaultPermission;
  return user.backendPermissions[backendId] ?? null;
}

export function userCanOperateBackend(
  user: SessionUser | null | undefined,
  backendId: string | undefined,
): boolean {
  return userBackendPermission(user, backendId) === "operate";
}

export function usePermissions() {
  const { backend, user } = useApp();
  const isAdmin = isAdminUser(user);
  const permission = (backendId = backend.id) => userBackendPermission(user, backendId);
  const canOperate = (backendId = backend.id) => userCanOperateBackend(user, backendId);
  return {
    user: user ?? null,
    isAdmin,
    permission,
    canOperate,
    readonly: Boolean(user && !canOperate(backend.id)),
  };
}
