import { Inbox } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Notice } from "@/components/ui/Notice";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export function Empty({
  children,
  title,
  icon = <Inbox size={20} />,
  description,
  actions,
  size = "default",
  className,
  ...props
}: {
  children?: ReactNode;
  title?: ReactNode;
  icon?: ReactNode | false;
  description?: ReactNode;
  actions?: ReactNode;
  size?: "compact" | "default";
  className?: string;
  [key: `data-${string}`]: unknown;
}) {
  const { t } = useI18n();
  const heading = useId();
  const compact = size === "compact";
  const Root = title == null ? "div" : "section";
  const Title = title == null ? "div" : "h2";
  return (
    <Root
      {...props}
      aria-labelledby={title == null ? undefined : heading}
      className={cn(
        "panel-empty flex w-full min-w-0 flex-col items-center justify-center text-center",
        compact ? "gap-2 py-4" : "gap-3",
        title == null
          ? compact
            ? undefined
            : "h-full min-h-24 p-4"
          : "card-surface mx-auto max-w-[26rem] p-5",
        className,
      )}
    >
      <div
        className={cn("grid w-full min-w-0 justify-items-center", compact ? "gap-1.5" : "gap-2")}
      >
        {icon !== false && icon != null && (
          <span
            aria-hidden="true"
            className={cn(
              "grid place-items-center rounded-full border bg-hatch text-muted-foreground",
              compact ? "size-9 [&_svg]:size-4" : "size-12 [&_svg]:size-5",
            )}
          >
            {icon}
          </span>
        )}
        <Title
          data-slot="empty-title"
          id={title == null ? undefined : heading}
          className={
            title == null
              ? compact
                ? "text-xs font-medium text-muted-foreground"
                : "text-sm font-medium"
              : "text-panel-title leading-5 font-semibold tracking-tight"
          }
        >
          {title ?? children ?? t("ui.empty.default")}
        </Title>
        {description && (
          <p className="w-full max-w-xs text-xs leading-relaxed wrap-anywhere text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex max-w-full flex-wrap items-center justify-center gap-2">{actions}</div>
      )}
    </Root>
  );
}

export function Issue({ error }: { error: Error | null | undefined }) {
  return error ? (
    <Notice tone="error" role="alert" className="issue">
      {error.message}
    </Notice>
  ) : null;
}
