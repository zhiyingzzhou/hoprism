import { RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { BasePage } from "@/components/layout/BasePage";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";

export function UnlockPage({
  children,
  testAll,
  busy = false,
  loading,
}: {
  children: ReactNode;
  testAll?: () => void;
  busy?: boolean;
  loading?: boolean;
}) {
  const { t } = useI18n();
  return (
    <BasePage
      className="unlock-page"
      title={t("unlock.title")}
      links
      loading={loading}
      header={
        <Button
          type="button"
          className="ml-1 h-9 px-4"
          aria-busy={busy || undefined}
          disabled={!testAll}
          onClick={testAll}
        >
          <RefreshCw className={busy ? "motion-safe:animate-spin" : undefined} aria-hidden />
          {t("unlock.testAll")}
        </Button>
      }
    >
      {children}
    </BasePage>
  );
}
