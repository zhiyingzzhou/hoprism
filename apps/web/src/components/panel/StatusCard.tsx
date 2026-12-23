import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

type Props = Omit<ComponentProps<"article">, "title"> & {
  icon: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  actions: ReactNode;
  footer?: ReactNode;
  overlay?: ReactNode;
};

export function StatusCard({
  icon,
  title,
  subtitle,
  actions,
  footer,
  overlay,
  children,
  className,
  ...props
}: Props) {
  return (
    <article
      {...props}
      data-slot="status-card"
      className={cn("card-surface relative flex h-full min-h-37 min-w-0 flex-col p-5", className)}
    >
      <header className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
        <span
          data-slot="card-mark"
          className="grid size-11 place-items-center rounded-2xl bg-surface ring-1 ring-border"
        >
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="truncate font-semibold">{title}</h2>
          {subtitle}
        </div>
        {actions}
      </header>
      <div data-slot="card-content" className="mt-3 min-w-0 flex-1">
        {children}
      </div>
      {footer && (
        <footer
          data-slot="card-footer"
          className="min-w-0 text-xs text-muted-foreground tabular-nums"
        >
          {footer}
        </footer>
      )}
      {overlay}
    </article>
  );
}

export function StatCell({
  label,
  value,
  asHeading = false,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  asHeading?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("surface-inset px-3 py-2", className)}>
      <div className="text-2xs text-muted-foreground">{label}</div>
      {asHeading ? (
        <h3 className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">{value}</h3>
      ) : (
        <div className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">{value}</div>
      )}
    </div>
  );
}
