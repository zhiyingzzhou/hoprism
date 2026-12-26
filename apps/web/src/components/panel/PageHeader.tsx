import { type ReactNode, useLayoutEffect, useRef } from "react";

const toolbarBottom = "--panel-toolbar-bottom";
let activeHeader: HTMLElement | null = null;

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  const headerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    activeHeader = header;
    const root = header.ownerDocument.documentElement;
    const next = header.nextElementSibling;
    const end = next?.hasAttribute("data-toolbar-end") ? next : header;
    const syncToolbarBottom = () => {
      if (activeHeader !== header) return;
      root.style.setProperty(toolbarBottom, `${end.getBoundingClientRect().bottom}px`);
    };
    syncToolbarBottom();
    const observer = new ResizeObserver(syncToolbarBottom);
    observer.observe(header);
    if (end !== header) observer.observe(end);
    window.addEventListener("resize", syncToolbarBottom);
    window.addEventListener("scroll", syncToolbarBottom, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncToolbarBottom);
      window.removeEventListener("scroll", syncToolbarBottom);
      if (activeHeader === header) {
        activeHeader = null;
        root.style.removeProperty(toolbarBottom);
      }
    };
  }, []);

  return (
    <header ref={headerRef} className="page-head">
      <div className="flex min-w-0 items-baseline gap-3">
        <h1 className="page-title truncate text-page-title leading-normal font-bold tracking-tight">
          {title}
        </h1>
        {subtitle && (
          <p className="hidden truncate text-sm text-muted-foreground sm:block">{subtitle}</p>
        )}
      </div>
      {actions}
    </header>
  );
}
