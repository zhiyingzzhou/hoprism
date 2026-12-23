import { type ReactNode, useState } from "react";
import { Issue } from "@/components/panel/Empty";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { api, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import { download } from "@/lib/format";
import { useAction, useApp } from "@/lib/queries/context";
import { useStateInfo } from "@/lib/queries/profiles";
import { BaselineDialog } from "./BaselineDialog";

export function InstanceFiles({ extra }: { extra?: ReactNode } = {}) {
  const { t } = useI18n();
  const { backend } = useApp(),
    state = useStateInfo(),
    action = useAction();
  const [baselineOpen, setBaselineOpen] = useState(false);
  const source = sourceRequest(backend);
  const baselineMode = state.data?.hasBaseline ? "update" : "initial";

  return (
    <section className="backup-target" aria-label={t("backup.instanceConfigTitle")}>
      <h3>{t("backup.instanceConfigNamed", { name: backend.name })}</h3>
      <p>
        {state.data?.hasBaseline
          ? t("backup.instanceHasBaseline")
          : t("backup.instanceMissingBaseline")}{" "}
        {state.data?.revertedToBaseline
          ? t("backup.instanceRevertedHint")
          : t("backup.instanceExportHint")}
      </p>
      <Issue error={state.error} />
      <div className="toolbar wrap">
        <Button
          size="sm"
          disabled={action.isPending}
          onClick={() =>
            action.mutate({
              keys: [],
              run: async () => {
                const file = await value(
                  api.GET("/backends/{backend}/export/config.yaml", { ...source, parseAs: "blob" }),
                );
                download("config.yaml", file);
              },
            })
          }
        >
          {t("backup.exportInstanceConfig")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!state.data?.version || action.isPending}
          onClick={() => setBaselineOpen(true)}
        >
          {t("backup.importBaseline")}
        </Button>
        {extra}
      </div>
      <BaselineDialog
        open={baselineOpen}
        mode={baselineMode}
        version={state.data?.version}
        onClose={() => setBaselineOpen(false)}
      />
    </section>
  );
}
