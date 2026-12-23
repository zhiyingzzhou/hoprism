export type BootSurface = "pending" | "workspace" | "first-connect" | "auth-setup" | "auth-local";

export const bootSurfaces: readonly BootSurface[] = [
  "pending",
  "workspace",
  "first-connect",
  "auth-setup",
  "auth-local",
];

const validBootSurfaces = new Set<string>(bootSurfaces);

export function parseBootSurface(value: string | null | undefined): BootSurface {
  return value && validBootSurfaces.has(value) ? (value as BootSurface) : "pending";
}

export function readInitialBootSurface(): BootSurface {
  if (typeof document === "undefined") return "pending";
  return parseBootSurface(document.documentElement.dataset.bootSurface);
}
