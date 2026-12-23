import { Link } from "react-router-dom";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage, PageToolbar } from "@/components/layout/BasePage";
import { EnhancementCard, ProfileCard } from "@/components/profiles/ProfileCard";
import { Button } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { type Profile, useProfiles } from "@/lib/queries/profiles";
import { ProfileImportBar } from "./ProfileImportBar";
import "./profile-library.css";

export function ProfileLibrarySkeleton({
  label,
  profiles,
}: {
  label?: string;
  profiles?: Profile[];
}) {
  const { t } = useI18n();
  const placeholders = profiles?.length ?? 3;
  return (
    <LoadingSkeleton
      kind="cards"
      label={label ?? t("profiles.loadingList")}
      className={placeholders ? "flow-card-grid profile-grid profile-card-placeholders" : "sr-only"}
    >
      {Array.from({ length: placeholders }, (_, index) => {
        const item = profiles?.[index];
        return <ProfileCard key={item?.id ?? index} profile={item} aria-hidden="true" pending />;
      })}
    </LoadingSkeleton>
  );
}

export function UnmanagedProfileNote({ pending }: { pending?: boolean }) {
  const { t } = useI18n();
  return (
    <p className="profile-library-note">
      {t("profiles.unmanagedNote")}
      {pending ? (
        <SkeletonBlock className="mx-2 w-[4em]" />
      ) : (
        <Button variant="link" size="xs" asChild>
          <Link to="/settings?tab=backends">{t("profiles.manageBackends")}</Link>
        </Button>
      )}
    </p>
  );
}

export function ProfilesRouteSkeleton({ managed = false }: { managed?: boolean }) {
  const { t } = useI18n();
  const profiles = useProfiles(false, false);
  return (
    <BasePage
      full
      title={t("profiles.title")}
      className="profiles-page"
      header={
        <PageToolbar className="profile-route-tools" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((index) => (
            <SkeletonBlock key={index} shape="circle" />
          ))}
        </PageToolbar>
      }
    >
      <ProfileImportBar pending />
      {!managed && <UnmanagedProfileNote pending />}
      <ScrollArea
        className="profile-library-area"
        viewportClassName="profile-library"
        contentClassName="profile-library-content"
      >
        <ProfileLibrarySkeleton label={t("profiles.loadingWorkspace")} profiles={profiles.data} />
        <div className="profile-enhancements profile-route-enhancements" aria-hidden="true">
          {(["Merge", "Script"] as const).map((id) => (
            <EnhancementCard
              key={id}
              kind={id}
              pending
              actions={
                <>
                  {id === "Script" && <SkeletonBlock shape="circle" className="size-8" />}
                  <SkeletonBlock shape="circle" className="size-8" />
                </>
              }
            />
          ))}
        </div>
      </ScrollArea>
    </BasePage>
  );
}
