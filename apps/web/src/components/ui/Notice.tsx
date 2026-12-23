import { Branch as DismissableLayerBranch } from "@radix-ui/react-dismissable-layer";
import { CheckCircle2, CircleAlert, Info, OctagonAlert, TriangleAlert, X } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export type NoticeTone = "info" | "success" | "warning" | "error" | "neutral";
export type NoticeAppearance = "filled" | "soft";

const SOFT_CLASSES: Record<NoticeTone, string> = {
  info: "border border-info/30 bg-info/10 text-foreground",
  success: "border border-success/35 bg-success/10 text-foreground",
  warning: "border border-warning/40 bg-warning/10 text-warning-foreground",
  error: "border border-destructive/25 bg-destructive/10 text-destructive-text",
  neutral: "border border-border/70 bg-accent/80 text-accent-foreground",
};

const SOFT_ICON_CLASSES: Record<NoticeTone, string> = {
  info: "text-info-text",
  success: "text-success-text",
  warning: "text-warning-foreground",
  error: "text-destructive-text",
  neutral: "text-accent-foreground",
};

function defaultIcon(tone: NoticeTone, appearance: NoticeAppearance) {
  switch (tone) {
    case "success":
      return <CheckCircle2 />;
    case "warning":
      return <TriangleAlert />;
    case "error":
      return appearance === "filled" ? <OctagonAlert /> : <CircleAlert />;
    default:
      return <Info />;
  }
}

export type NoticeProps = Omit<HTMLAttributes<HTMLElement>, "children"> & {
  tone?: NoticeTone;
  appearance?: NoticeAppearance;
  floating?: boolean;
  as?: "div" | "output";
  icon?: ReactNode | null;
  actions?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  children: ReactNode;
};

export function Notice({
  tone = "info",
  appearance = "soft",
  floating = false,
  as = "div",
  icon,
  actions,
  onClose,
  closeLabel,
  className,
  style,
  children,
  ...props
}: NoticeProps) {
  const { t } = useI18n();
  const resolvedCloseLabel = closeLabel ?? t("console.closeNotice");
  const isFilled = appearance === "filled";
  const resolvedIcon = icon === undefined ? defaultIcon(tone, appearance) : icon;
  const surfaceClass = isFilled ? "notice-filled" : SOFT_CLASSES[tone];
  const content = (
    <>
      {resolvedIcon != null && (
        <span
          data-slot="notice-icon"
          aria-hidden
          className={cn(
            "grid size-4 shrink-0 place-items-center [&_svg]:size-4",
            !isFilled && SOFT_ICON_CLASSES[tone],
          )}
        >
          {resolvedIcon}
        </span>
      )}
      <div
        data-slot="notice-message"
        className={cn("min-w-0 flex-1 whitespace-pre-line wrap-anywhere")}
      >
        {children}
        {actions && <div className="mt-2">{actions}</div>}
      </div>
      {onClose && (
        <IconBtn
          bare
          label={resolvedCloseLabel}
          className={cn(
            "-me-1 size-6 shrink-0 [&_svg]:size-icon-sm",
            isFilled
              ? "text-notice-foreground hover:bg-notice-foreground/15 hover:text-notice-foreground focus-visible:ring-notice-focus"
              : "text-current hover:bg-foreground/10 hover:text-current",
          )}
          onClick={onClose}
        >
          <X aria-hidden />
        </IconBtn>
      )}
    </>
  );

  const rootClassName = cn(
    "flex min-w-0 max-w-full items-center gap-2.5 px-3.5 py-2.5 text-control leading-5",
    floating ? "panel-notice rounded-lg shadow-float" : "rounded-xl",
    surfaceClass,
    className,
  );

  if (floating) {
    return (
      <DismissableLayerBranch
        data-slot="notice"
        data-tone={tone}
        className={rootClassName}
        style={style}
        {...props}
      >
        {content}
      </DismissableLayerBranch>
    );
  }

  const Root = as === "output" ? "output" : "div";
  return (
    <Root data-slot="notice" data-tone={tone} className={rootClassName} style={style} {...props}>
      {content}
    </Root>
  );
}
