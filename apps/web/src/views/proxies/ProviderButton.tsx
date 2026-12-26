import { Database } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { ProviderTriggerSkeleton } from "./GroupSkeletons";
import { providerEntries } from "./members";
import { ProviderDialog, type ProviderDialogProps } from "./ProviderDialog";
import { useProviderRefresh } from "./useProviderRefresh";
import { unsupportedProviders } from "./useRuntimeSources";

export function ProviderButton(props: ProviderDialogProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const refresh = useProviderRefresh("proxy");
  const { data, error, isLoading } = props.collection;
  if (!open && isLoading) return <ProviderTriggerSkeleton />;
  if (
    !open &&
    !providerEntries(data?.providers ?? {}).length &&
    (!error || unsupportedProviders(error))
  )
    return null;
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Database aria-hidden />
        {t("proxyView.providers")}
      </Button>
      {open && <ProviderDialog {...props} close={() => setOpen(false)} refresh={refresh} />}
    </>
  );
}
