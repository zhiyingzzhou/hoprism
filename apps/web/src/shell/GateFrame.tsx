import type { ReactNode } from "react";
import { Mark } from "../components/BrandMark.tsx";
import { Button } from "../components/ui/Button.tsx";
import { useI18n } from "../i18n/index.tsx";
import {
  type Language,
  languageOptions,
  loadLanguage,
  setCurrentLanguage,
} from "../i18n/messages.ts";
import { cn } from "../lib/utils.ts";

type GateSize = "sm" | "md" | "lg";

function GateLanguageToggle() {
  const { language } = useI18n();
  const next: Language = language === "en-US" ? "zh-CN" : "en-US";
  const label = languageOptions.find((opt) => opt.value === next)?.label ?? next;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
      onClick={() => {
        try {
          localStorage.setItem("hoprism.shellLanguage", next);
        } catch {}
        void loadLanguage(next).then(() => {
          document.documentElement.lang = next;
          setCurrentLanguage(next);
        });
      }}
    >
      {label}
    </Button>
  );
}

/**
 * Shared standalone card layout for pre-workspace gateways (auth, first-connect).
 */
export function GateFrame({
  size = "md",
  bootOutline = false,
  hideLanguageToggle = false,
  title,
  description,
  footer,
  children,
}: {
  size?: GateSize;
  bootOutline?: boolean;
  hideLanguageToggle?: boolean;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main
      className="grid min-h-dvh place-items-center p-(--page-gutter) py-8"
      data-boot-outline={bootOutline ? "" : undefined}
    >
      <section
        data-slot="gate-card"
        className={cn(
          "card-surface w-full overflow-hidden",
          size === "sm" ? "max-w-[26rem]" : size === "lg" ? "max-w-[40rem]" : "max-w-[33rem]",
        )}
      >
        <header className="border-b border-border/70 px-6 pt-6 pb-5 sm:px-7 sm:pt-7">
          <div className="flex items-start justify-between gap-3">
            <Mark subtitle />
            {!bootOutline && !hideLanguageToggle && <GateLanguageToggle />}
          </div>
          <div className="mt-5 space-y-1.5">
            <h1 className="text-page-title leading-tight font-semibold tracking-tight text-foreground">
              {title}
            </h1>
            {description && (
              <p className="text-control leading-relaxed text-muted-foreground">{description}</p>
            )}
          </div>
        </header>
        <div className="px-6 py-5 sm:px-7 sm:py-6">{children}</div>
        {footer && (
          <footer className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 border-t border-border/70 bg-surface/50 px-6 py-3 text-xs text-muted-foreground sm:px-7">
            {footer}
          </footer>
        )}
      </section>
    </main>
  );
}
