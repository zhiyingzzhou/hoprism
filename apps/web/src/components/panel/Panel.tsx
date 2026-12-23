import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

const tones = {
  primary: "text-foreground classic:bg-accent classic:text-accent-foreground",
  upload: "text-upload-text classic:bg-upload/12",
  danger: "text-destructive-text classic:bg-destructive/12",
  success: "text-success-text classic:bg-success/12",
  warning: "text-warning-foreground classic:bg-warning/15",
  memory: "text-memory-text classic:bg-memory/12",
};

type Props = Omit<ComponentProps<"section">, "title"> & {
  title?: ReactNode;
  titleExtra?: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  tone?: keyof typeof tones;
  wrapTitle?: boolean;
  headerClassName?: string;
  bodyClassName?: string;
  bodyStyle?: CSSProperties;
};

export function Panel({
  title,
  titleExtra,
  subtitle,
  icon,
  actions,
  children,
  tone = "primary",
  className,
  wrapTitle,
  headerClassName,
  bodyClassName,
  bodyStyle,
  ...section
}: Props) {
  return (
    <section
      {...section}
      data-slot="panel"
      className={cn("card-surface flex min-w-0 flex-col", className)}
    >
      {title != null && (
        <header
          data-slot="panel-heading"
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-(--panel-gap,0.75rem) px-5 pt-5 pb-1",
            headerClassName,
          )}
        >
          <div className="flex min-w-0 items-center gap-(--panel-gap,0.75rem)">
            {icon && (
              <span
                data-slot="panel-symbol"
                className={cn(
                  "grid size-9 shrink-0 place-items-center rounded-xl bg-card ring-1 ring-border ring-inset [&_svg]:size-4.5 classic:ring-0",
                  tones[tone],
                )}
              >
                {icon}
              </span>
            )}
            <div className="flex min-w-0 items-center gap-2">
              <div className="min-w-0">
                <h2
                  className={cn(
                    "text-panel-title font-semibold tracking-tight",
                    wrapTitle ? "wrap-anywhere text-balance" : "truncate",
                  )}
                >
                  {title}
                </h2>
                {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
              </div>
              {titleExtra}
            </div>
          </div>
          {actions && (
            <div
              data-slot="panel-actions"
              className="flex shrink-0 items-center gap-(--panel-action-gap,0.25rem)"
            >
              {actions}
            </div>
          )}
        </header>
      )}
      <div
        data-slot="panel-body"
        className={cn("min-w-0 flex-1 p-5", title != null && "pt-4", bodyClassName)}
        style={bodyStyle}
      >
        {children}
      </div>
    </section>
  );
}
