import { useLocation, useSearchParams } from "react-router-dom";
import { BasePage } from "@/components/layout/BasePage";
import { Empty, Issue } from "@/components/panel/Empty";
import { useI18n } from "@/i18n";
import { useCore } from "@/lib/queries/core";
import type { Resources } from "./dae/Controls";
import { DaeResource } from "./dae/DaeResource";
import { DaeCapabilitiesSkeleton, DaeTabs } from "./dae/DaeSkeletons";
import { daeSelection, resolveDaeRoute } from "./dae/routes";

export default function Dae() {
  const { t } = useI18n();
  const path = useLocation().pathname;
  const [params, setParams] = useSearchParams();
  const [title, options] = resolveDaeRoute(path, t) ?? resolveDaeRoute("/", t) ?? ["dae", []];
  const capabilities = useCore<{ resources: Resources }>("capabilities", 30000);
  const caps = capabilities.data?.resources || {};
  const { tabs, active } = daeSelection(options, params.get("tab"), caps);

  return (
    <BasePage title={title}>
      <p className="sr-only">{t("dae.srDesc")}</p>
      <Issue error={capabilities.error} />
      {capabilities.isLoading ? (
        <DaeCapabilitiesSkeleton />
      ) : !active ? (
        <Empty>
          {capabilities.fetchStatus === "paused"
            ? t("dae.offlineCaps")
            : capabilities.error
              ? t("dae.errorCaps")
              : t("dae.noResources")}
        </Empty>
      ) : (
        <>
          <DaeTabs tabs={tabs} active={active[0]} onSelect={(tab) => setParams({ tab })} />
          <DaeResource key={active[0]} tab={active} caps={caps} />
        </>
      )}
    </BasePage>
  );
}
