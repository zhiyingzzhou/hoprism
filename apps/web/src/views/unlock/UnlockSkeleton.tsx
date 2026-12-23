import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { useI18n } from "@/i18n";
import { services, useUnlockItems } from "./services";
import { UnlockCardFrame } from "./UnlockCardFrame";
import { UnlockPage } from "./UnlockPage";

export function UnlockRouteSkeleton() {
  const list = useUnlockItems(false);
  return (
    <UnlockPage loading>
      <UnlockSkeleton count={list.data?.length} />
    </UnlockPage>
  );
}

export function UnlockSkeleton({ count = Object.keys(services).length }: { count?: number }) {
  const { t } = useI18n();
  const slots = Array.from({ length: count }, (_, n) => `unlock-slot-${n + 1}`);
  return (
    <LoadingSkeleton
      kind="cards"
      label={t("unlock.loading")}
      className="flow-card-grid unlock-grid"
    >
      {slots.map((slot) => (
        <UnlockCardFrame
          key={slot}
          icon={<SkeletonBlock shape="rect" className="unlock-mark" />}
          title={<SkeletonBlock style={{ width: "66%", height: "1lh" }} />}
          action={<SkeletonBlock shape="circle" className="card-action-size" />}
          status={
            <SkeletonBlock shape="rect" className="h-5 rounded-full" style={{ width: "5ch" }} />
          }
        />
      ))}
    </LoadingSkeleton>
  );
}
