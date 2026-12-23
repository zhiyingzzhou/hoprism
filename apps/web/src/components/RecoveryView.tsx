import { FileWarning, RotateCw } from "lucide-react";
import { Mark } from "@/components/BrandMark";
import { Button } from "@/components/ui/Button";

type Props = {
  standalone?: boolean;
  title: string;
  description: string;
  action: string;
  onRetry: () => void;
  busy?: boolean;
  urgency?: "alert" | "status";
};

export function RecoveryView({
  standalone = false,
  title,
  description,
  action,
  onRetry,
  busy = false,
  urgency = "alert",
}: Props) {
  const Frame = standalone ? "main" : "section";

  return (
    <Frame
      className={`grid p-(--page-gutter) ${standalone ? "min-h-dvh" : "h-full overflow-auto"}`}
    >
      <div
        data-slot="recovery-card"
        className="card-surface m-auto flex w-full max-w-[26rem] flex-col items-start gap-6 p-6 sm:p-8"
      >
        {standalone ? (
          <Mark />
        ) : (
          <span
            aria-hidden="true"
            className="surface-inset grid size-10 place-items-center text-muted-foreground"
          >
            <FileWarning className="size-5" />
          </span>
        )}
        <div role={urgency} className="space-y-2">
          <h1 className="text-page-title leading-tight font-semibold tracking-tight">{title}</h1>
          <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
        </div>
        <Button type="button" disabled={busy} aria-busy={busy || undefined} onClick={onRetry}>
          <RotateCw aria-hidden="true" className={busy ? "motion-safe:animate-spin" : undefined} />
          {action}
        </Button>
      </div>
    </Frame>
  );
}
