import { X } from "lucide-react";
import { Tabs } from "radix-ui";
import { type ComponentProps, type ReactNode, type RefObject, useState } from "react";
import { Button, IconBtn } from "@/components/ui/Button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { useDialogPull } from "@/lib/useDialogPull";
import { segmentClass, segmentGroupClass } from "./Segmented";
import "./record-inspector.css";

export type InspectorSelection<T> = { item: T; opener: HTMLElement };

export function RecordInspector({
  title,
  badge,
  children,
  opener,
  fallbackFocus,
  onClose,
}: {
  title: string;
  badge: ReactNode;
  children: ReactNode;
  opener: HTMLElement;
  fallbackFocus: RefObject<HTMLInputElement | null>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const pull = useDialogPull(onClose);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        ref={pull}
        drawer
        className="record-inspector"
        aria-describedby={undefined}
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          if (document.activeElement?.closest("[data-editing-draft]")) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          // A virtual row can disappear while its details are open.
          const target = opener.isConnected ? opener : fallbackFocus.current;
          if (target) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
      >
        <header className="inspector-bar">
          <DialogTitle>{title}</DialogTitle>
          {badge}
          <IconBtn bare label={t("ui.inspector.close")} onClick={onClose}>
            <X aria-hidden />
          </IconBtn>
        </header>
        {children}
      </DialogContent>
    </Dialog>
  );
}

// Radix Tabs passes the panel's ID, keyboard focus and ref to the actual scrollable viewport.
function InspectorPanel({ children, hidden, ref, ...panelProps }: ComponentProps<"div">) {
  return (
    <ScrollArea
      className="inspector-panel-frame"
      hidden={hidden}
      viewportRef={ref}
      viewportClassName="inspector-panel inspector-scroll"
      viewportProps={panelProps}
    >
      {children}
    </ScrollArea>
  );
}

export function InspectorTabs({
  label,
  children,
  raw,
  actions,
  loading = false,
}: {
  label: string;
  children: ReactNode;
  raw?: ReactNode;
  actions?: ReactNode;
  loading?: boolean;
}) {
  const { t } = useI18n();
  const [view, setView] = useState("overview");
  return (
    <Tabs.Root value={view} onValueChange={setView} className="inspector-views">
      <Tabs.List className={`${segmentGroupClass} inspector-tabs`} aria-label={label}>
        <Tabs.Trigger value="overview" asChild>
          <Button
            type="button"
            variant="plain"
            focus="inset"
            className={segmentClass(view === "overview", "sm")}
            disabled={loading}
          >
            {t("ui.inspector.overview")}
          </Button>
        </Tabs.Trigger>
        <Tabs.Trigger value="raw" asChild>
          <Button
            type="button"
            variant="plain"
            focus="inset"
            className={segmentClass(view === "raw", "sm")}
            disabled={loading}
          >
            {t("ui.inspector.raw")}
          </Button>
        </Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="overview" forceMount hidden={view !== "overview"} asChild>
        <InspectorPanel>{children}</InspectorPanel>
      </Tabs.Content>
      <Tabs.Content value="raw" asChild>
        <InspectorPanel>{raw}</InspectorPanel>
      </Tabs.Content>
      {actions && <footer className="inspector-actions">{actions}</footer>}
    </Tabs.Root>
  );
}
