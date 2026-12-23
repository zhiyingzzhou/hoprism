import { useI18n } from "../i18n/index.tsx";
import { defaultPaths } from "../lib/preferences.ts";
import { Mark } from "./BrandMark.tsx";

export function WorkspaceBoot({
  collapsed = false,
  initial = false,
}: {
  collapsed?: boolean;
  initial?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      className={`shell boot-placeholder${collapsed ? " rail-small" : ""}`}
      data-boot-outline={initial ? "" : undefined}
      role="status"
      aria-label={initial ? t("ui.boot.starting") : t("ui.boot.connecting")}
      aria-busy="true"
    >
      <div className="workspace-rail" aria-hidden="true" inert>
        <div className="rail-surface">
          <aside className="sidebar">
            <div className="the-logo">
              <Mark subtitle />
              <span className="outline-block size-8 shrink-0" />
            </div>
            <div className="sidebar-search outline-expanded">
              <span className="outline-block h-3 w-12" />
            </div>
            <div className="sidebar-scroll-area min-h-0 flex-1 overflow-hidden">
              <div className="sidebar-scroll-content flex min-h-full flex-col gap-3">
                <div className="flex-1">
                  <ul className="the-menu">
                    {defaultPaths.map((path) => (
                      <li key={path} className="sidebar-link">
                        <span className="outline-block size-4.5 shrink-0" />
                        <span className="outline-word outline-expanded">
                          {t("ui.boot.navPlaceholder")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="sidebar-version-wrap">
                  <div className="sidebar-version-btn">
                    <span className="outline-block size-3.5 shrink-0" />
                    <span className="outline-expanded outline-block h-3 w-14" />
                  </div>
                </div>
                <div className="the-traffic outline-expanded">
                  <div className="traffic-heading">
                    <i className="quiet-dot" />
                    <strong>{t("ui.traffic.statusHeading")}</strong>
                  </div>
                  <div className="traffic-readings">
                    {["up", "down", "memory"].map((key) => (
                      <div key={key} className="traffic-reading">
                        <span className="outline-block h-3 w-20" />
                      </div>
                    ))}
                    <span className="traffic-graph outline-block" />
                  </div>
                </div>
                <span className="outline-condensed outline-block mx-auto h-11 w-6 shrink-0" />
              </div>
            </div>
          </aside>
          <div className="topbar">
            <div className="mobile-brand">
              <span className="outline-block size-9 pointer-coarse:size-11" />
              <Mark />
            </div>
            <div className="workspace-actions">
              <span className="outline-condensed outline-block shrink-0 workspace-action-btn" />
              <span className="backend-select">
                <span className="outline-block size-3.5 shrink-0" />
                <span className="outline-expanded outline-block h-3 w-20 min-w-0" />
              </span>
              <span className="outline-block shrink-0 workspace-action-btn" />
            </div>
          </div>
        </div>
      </div>
      <main className="content" aria-hidden="true" inert>
        <div className="page-head">
          <span className="outline-title outline-block" />
        </div>
      </main>
    </div>
  );
}
