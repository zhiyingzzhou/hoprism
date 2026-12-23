import type { Location } from "react-router-dom";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { useI18n } from "@/i18n";
import type { Backend, Models } from "@/lib/api";

type Props = {
  location: Pick<Location, "pathname" | "search">;
  backend: Backend;
  settings?: Models["Preferences"];
};

export function RouteSkeleton({ location, backend }: Props) {
  const { t } = useI18n();
  const path = location.pathname.replace(/\/+$/, "") || "/";

  const title = (() => {
    if (backend.kind === "dae") {
      switch (path) {
        case "/":
          return t("dae.route.overview");
        case "/proxies":
          return t("dae.route.proxies");
        case "/rules":
          return t("dae.route.rules");
        case "/connections":
          return t("dae.route.connections");
        case "/logs":
          return t("dae.route.logs");
      }
    }
    switch (path) {
      case "/":
        return t("home.title");
      case "/proxies":
      case "/chains":
        return t("proxyView.titleGroups");
      case "/profile":
      case "/profiles":
        return t("profiles.title");
      case "/connections":
        return t("conn.title");
      case "/logs":
        return t("logs.title");
      case "/rules":
        return t("rules.title");
      case "/unlock":
        return t("unlock.title");
      case "/settings":
        return t("settings.title");
      default:
        return null;
    }
  })();

  if (title === null) return null;

  return (
    <BasePage title={title}>
      <LoadingSkeleton kind="cards" className="grid gap-3 pt-1">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <SkeletonBlock shape="rect" className="h-28 rounded-2xl" />
          <SkeletonBlock shape="rect" className="h-28 rounded-2xl" />
          <SkeletonBlock shape="rect" className="h-28 rounded-2xl hidden lg:block" />
        </div>
        <div className="grid gap-2.5">
          <SkeletonBlock shape="rect" className="h-14 rounded-2xl" />
          <SkeletonBlock shape="rect" className="h-14 rounded-2xl" />
          <SkeletonBlock shape="rect" className="h-14 rounded-2xl" />
        </div>
      </LoadingSkeleton>
    </BasePage>
  );
}
