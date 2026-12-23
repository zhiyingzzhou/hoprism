import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { PageLinks } from "@/components/layout/PageLinks";
import { PageHeader } from "@/components/panel/PageHeader";
import { ScrollArea } from "@/components/ui/ScrollArea";

type Props = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  title: ReactNode;
  header?: ReactNode;
  links?: boolean | "own-settings";
  loading?: boolean;
  subtitle?: ReactNode;
  full?: boolean;
};

export function PageToolbar({
  spacing = "normal",
  className = "",
  ...props
}: ComponentPropsWithoutRef<"div"> & { spacing?: "none" | "normal" | "wide" }) {
  return <div {...props} className={`page-toolbar ${className}`} data-spacing={spacing} />;
}

export function BasePage({
  title,
  header,
  links,
  loading,
  subtitle,
  full,
  children,
  className = "",
  ...props
}: Props) {
  return (
    <section {...props} className={`page-shell ${className}`}>
      <PageHeader
        title={title}
        subtitle={subtitle}
        actions={
          links ? (
            <div className="page-head-actions">
              <PageLinks settings={links !== "own-settings"} loading={loading} />
              {header}
            </div>
          ) : (
            header
          )
        }
      />
      {full ? (
        children
      ) : (
        <ScrollArea className="flex-1" viewportClassName="page-scroll">
          {children}
        </ScrollArea>
      )}
    </section>
  );
}
