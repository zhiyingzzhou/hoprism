import { Issue } from "@/components/panel/Empty";
import { Button } from "@/components/ui/Button";
import { FormDialogContent } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { useCore } from "@/lib/queries/core";
import { listenerRows, ParameterList } from "./ParameterList";

export default function KernelListenersDialog({ close }: { close: () => void }) {
  const { t } = useI18n();
  const config = useCore<Record<string, unknown>>("config");
  return (
    <FormDialogContent
      title={t("cfg.kernelListeners")}
      cancelBtn={t("common.close")}
      disableOk
      onCancel={close}
    >
      {config.isError ? (
        <div className="stack">
          <Issue error={config.error} />
          <Button variant="outline" onClick={() => void config.refetch()}>
            {t("cfg.reload")}
          </Button>
        </div>
      ) : (
        <ParameterList
          label={t("cfg.kernelListenersAria")}
          rows={listenerRows(config.data)}
          loading={config.isPending}
        />
      )}
    </FormDialogContent>
  );
}
