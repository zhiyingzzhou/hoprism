import type { Backend } from "@/lib/api";

export function clashCoreAvailable(backend: Backend, maintenance: boolean): boolean {
  return maintenance && (backend.kind === "mihomo" || backend.kind === "smart");
}
