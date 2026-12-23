import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { PageLinks } from "@/components/layout/PageLinks";
import { PageHeader } from "@/components/panel/PageHeader";
import { ScrollArea } from "@/components/ui/ScrollArea";

type Props = Omit<ComponentPropsWithoutRef<"section">, "title"> & {
  title: ReactNode;
  header?: ReactNode;
  links?: boolean | "own-settings";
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
            <PageToolbar>
              <PageLinks settings={links !== "own-settings"} />
              {header}
            </PageToolbar>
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
