import type { ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Empty, Issue } from "@/components/panel/Empty";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";

function OutputLine({ children, divider = true }: { children: ReactNode; divider?: boolean }) {
  return (
    <div className="py-1.5 text-sm text-muted-foreground wrap-anywhere">
      <div>{children}</div>
      {divider && <hr className="mt-1.5 border-border/60" />}
    </div>
  );
}

export function ScriptConsole({
  entries,
  loading,
  error,
  retry,
  close,
}: {
  entries: Models["ScriptEntry"][];
  loading: boolean;
  error: Error | null;
  retry: () => void;
  close: () => void;
}) {
  const { t } = useI18n();
  return (
    <DialogFrame open onClose={close} showCloseButton={false} sheet>
      <DialogHeader>
        <DialogTitle>{t("ui.profiles.scriptConsole")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("ui.profiles.scriptConsoleDesc")}
        </DialogDescription>
      </DialogHeader>
      <Issue error={error} />
      {error && (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            {t("ui.profiles.reloadScriptOutput")}
          </Button>
        </div>
      )}
      <ScrollArea className="-mx-4 h-75" viewportClassName="px-4 select-text">
        {loading ? (
          <LoadingSkeleton kind="list" label={t("ui.profiles.loadingScriptOutput")}>
            {[60, 42, 55].map((width, index, list) => (
              <OutputLine key={width} divider={index < list.length - 1}>
                <SkeletonBlock
                  shape="rect"
                  className="me-2 inline-block h-6 rounded-xl align-middle"
                  style={{ width: "4ch" }}
                />
                <SkeletonBlock
                  style={{
                    display: "inline-block",
                    verticalAlign: "middle",
                    width: `${width}%`,
                  }}
                />
              </OutputLine>
            ))}
          </LoadingSkeleton>
        ) : entries.length ? (
          (() => {
            const seen = new Map<string, number>();
            return entries.map(({ level, message }, position) => {
              const base = `${level}:${message}`;
              const count = (seen.get(base) ?? 0) + 1;
              seen.set(base, count);
              return (
                <OutputLine
                  key={count === 1 ? base : `${base}#${count}`}
                  divider={position < entries.length - 1}
                >
                  <Tag
                    tone={level === "error" || level === "exception" ? "danger" : "muted"}
                    className="mr-2 align-middle"
                  >
                    {level}
                  </Tag>
                  <span className="align-middle">{message}</span>
                </OutputLine>
              );
            });
          })()
        ) : (
          !error && <Empty />
        )}
      </ScrollArea>
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={close}>
          {t("common.close")}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
