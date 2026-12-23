import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { useI18n } from "@/i18n";

export function TunControlFrame({
  home,
  note,
  settingsAction,
  children,
}: {
  home: boolean;
  note: ReactNode;
  settingsAction?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const row = (
    <div className={home ? "tun-control home-tun-control" : "tun-control"}>
      <div className="min-w-0 grow">
        <span className={home ? "home-tun-title" : "inline-flex items-center gap-x-1"}>
          {home ? (
            <>
              {t("tun.modeWithTag")}
              <Info className="size-3.5" aria-hidden />
            </>
          ) : (
            t("tun.mode")
          )}
          {settingsAction}
        </span>
        {note}
      </div>
      {children}
    </div>
  );
  return home ? <div className="home-tun">{row}</div> : row;
}

export function HomeTunShape() {
  const { t } = useI18n();
  return (
    <TunControlFrame
      home
      note={
        <div className="tun-note">
          <SkeletonBlock>{t("tun.skeletonNote")}</SkeletonBlock>
        </div>
      }
    >
      <SkeletonBlock shape="circle" className="size-8 shrink-0" />
      <SkeletonBlock shape="rect" className="h-5 w-9 shrink-0 rounded-full" />
    </TunControlFrame>
  );
}
