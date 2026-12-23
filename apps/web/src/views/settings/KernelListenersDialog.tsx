import { Issue } from "@/components/panel/Empty";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { useCore } from "@/lib/queries/core";
import { listeners, validPort } from "./proxy-access";

export default function KernelListenersDialog({ close }: { close: () => void }) {
  const { t } = useI18n();
  const config = useCore<Record<string, unknown>>("config");
  const current = config.data;
  const allowLan = current?.["allow-lan"];
  const bind = allowLan === false ? "127.0.0.1" : current?.["bind-address"];
  const missing = config.isPending ? t("cfg.reading") : t("cfg.notProvided");
  return (
    <ModalDialog
      open
      compact
      title={t("cfg.kernelListeners")}
      cancelBtn={t("common.close")}
      disableOk
      onCancel={close}
      onClose={close}
    >
      {config.isError ? (
        <div className="stack">
          <Issue error={config.error} />
          <Button variant="outline" onClick={() => void config.refetch()}>
            {t("cfg.reload")}
          </Button>
        </div>
      ) : (
        <dl
          className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm"
          aria-label={t("cfg.kernelListenersAria")}
        >
          <dt className="text-muted-foreground">{t("cfg.labelAllowLan")}</dt>
          <dd>
            {typeof allowLan === "boolean"
              ? allowLan
                ? t("cfg.statusEnabled")
                : t("cfg.statusDisabled")
              : missing}
          </dd>
          <dt className="text-muted-foreground">{t("cfg.bindAddress")}</dt>
          <dd className="break-all font-mono">
            {typeof bind === "string" && bind ? bind : missing}
          </dd>
          {listeners.map((item) => (
            <div className="contents" key={item.key}>
              <dt className="text-muted-foreground">{item.label}</dt>
              <dd className="tabular-nums">
                {current?.[item.key] === 0
                  ? t("cfg.statusDisabled")
                  : validPort(current?.[item.key])
                    ? String(current?.[item.key])
                    : missing}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </ModalDialog>
  );
}
