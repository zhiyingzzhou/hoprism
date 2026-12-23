import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { type Latency, latencyLabel, latencyTextClass } from "@/lib/delay";
import { cn } from "@/lib/utils";

type Props = {
  value: Latency;
  action?: { label: string; hint: string; disabled: boolean; run: () => void };
  className?: string;
  focus?: "outer" | "inset";
  unit?: boolean;
  untestedLabel?: string;
};

export function DelayBadge({ value, action, className, focus, unit, untestedLabel }: Props) {
  const { t } = useI18n();
  const style = cn(
    "tabular-nums inline-flex min-h-6 min-w-6 shrink-0 items-center gap-1 rounded-full font-mono text-2xs font-medium",
    latencyTextClass(value),
    className,
  );
  const label =
    value.state === "untested" && untestedLabel ? untestedLabel : latencyLabel(value, unit);
  const contents =
    value.state === "testing" ? (
      <span role="status" aria-label={t("ui.delay.testing")} className="inline-flex">
        <LoaderCircle className="size-3 motion-safe:animate-spin" aria-hidden />
      </span>
    ) : (
      <>
        {value.state !== "untested" && (
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
        )}
        {label}
      </>
    );
  return action ? (
    <Button
      focus={focus}
      variant="plain"
      type="button"
      className={style}
      disabled={action.disabled || value.state === "testing"}
      aria-label={action.label}
      data-tooltip-content={action.hint}
      onClick={action.run}
    >
      {contents}
    </Button>
  ) : (
    <span className={style} data-tooltip-content={"message" in value ? value.message : undefined}>
      {contents}
    </span>
  );
}
