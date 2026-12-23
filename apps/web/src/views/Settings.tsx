import { lazy } from "react";
import { useSearchParams } from "react-router-dom";
import { PageLoader } from "@/components/PageLoader";
import { usePermissions } from "@/lib/permissions";
import SettingsHome from "./SettingsHome";
import { type Tab, tabs, visibleTabs } from "./settings/catalog";
import { SettingsTabSkeleton } from "./settings/SettingsSkeleton";
import { SettingsTabPage } from "./settings/SettingsTabPage";

const pages = {
  preferences: lazy(() => import("./settings/Preferences")),
  core: lazy(() => import("./settings/Runtime")),
  backends: lazy(() => import("./settings/Backends")),
  users: lazy(() => import("./settings/Users")),
  dns: lazy(() => import("./settings/Dns")),
};
export default function Settings() {
  const [params, setParams] = useSearchParams();
  const { isAdmin } = usePermissions();
  const allowed = visibleTabs(isAdmin);
  const requested = params.get("tab"),
    tab =
      requested && Object.hasOwn(tabs, requested) && allowed.includes(requested as Tab)
        ? (requested as Tab)
        : null;
  const Page = tab ? pages[tab] : null;
  if (!Page || !tab)
    return (
      <SettingsHome open={(tab, section) => setParams(section ? { tab, section } : { tab })} />
    );
  return (
    <SettingsTabPage
      tab={tab}
      goBack={() => setParams({})}
      onTab={(next) => setParams({ tab: next })}
    >
      <PageLoader
        key={tab}
        fallback={<SettingsTabSkeleton tab={tab} section={params.get("section")} />}
      >
        <Page />
      </PageLoader>
    </SettingsTabPage>
  );
}
