import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { reconnectStreams } from "@/lib/stream-network";

export default function StreamStatus({
  status,
  paused,
  children,
}: {
  status: string;
  paused: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="stream-info">
      <span aria-hidden="true" className={status === "open" ? "status-dot" : "quiet-dot"} />
      <span role="status">
        {paused
          ? t("ui.stream.paused")
          : status === "open"
            ? t("ui.stream.open")
            : status === "offline"
              ? t("ui.stream.offline")
              : t("ui.stream.connecting")}
      </span>
      {status === "offline" && !paused && (
        <Button variant="ghost" size="sm" onClick={reconnectStreams}>
          {t("common.retry")}
        </Button>
      )}
      <span>{children}</span>
    </div>
  );
}
