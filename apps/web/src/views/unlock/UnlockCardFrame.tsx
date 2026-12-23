import type { ReactNode } from "react";
import { StatusCard } from "@/components/panel/StatusCard";
import "./unlock.css";

type Props = {
  name?: string;
  tone?: string;
  busy?: boolean;
  icon: ReactNode;
  title: ReactNode;
  action: ReactNode;
  status: ReactNode;
  timestamp?: string | null;
};

export function UnlockCardFrame({
  name,
  tone,
  busy,
  icon,
  title,
  action,
  status,
  timestamp,
}: Props) {
  return (
    <StatusCard
      className="unlock-card"
      data-service={name}
      data-tone={tone}
      aria-busy={busy || undefined}
      aria-hidden={name ? undefined : true}
      icon={icon}
      title={<span data-tooltip-content={name}>{title}</span>}
      actions={action}
      footer={
        timestamp && <time className="tabular-nums mt-4 block wrap-anywhere">{timestamp}</time>
      }
    >
      <div className="unlock-status flex min-w-0 flex-wrap items-center gap-1.5">{status}</div>
    </StatusCard>
  );
}
