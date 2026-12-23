import type { ReactNode } from "react";
import { Tag } from "@/components/ui/Badge";

export function LogLevelTag({ level, children }: { level?: string; children: ReactNode }) {
  const value = level?.toLowerCase();
  const tone =
    value === "error" || value === "err"
      ? "danger"
      : value === "warning" || value === "warn"
        ? "warning"
        : value === "info" || value === "inf"
          ? "primary"
          : "muted";
  return (
    <Tag className="log-type" tone={tone}>
      {children}
    </Tag>
  );
}
