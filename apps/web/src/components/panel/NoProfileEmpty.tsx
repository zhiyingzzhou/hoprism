import { ArrowRight, CloudDownload } from "lucide-react";
import { Link } from "react-router-dom";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Empty } from "@/components/panel/Empty";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";

export function NoProfileEmpty({
  count = 0,
  loading = false,
}: {
  count?: number;
  loading?: boolean;
}) {
  const { t } = useI18n();
  const title = count ? t("ui.noProfile.noActive") : t("ui.noProfile.noImported");
  const action = (
    <Button asChild>
      <Link to="/profile">
        {t("ui.noProfile.goToProfiles")}
        <ArrowRight aria-hidden />
      </Link>
    </Button>
  );
  const content = (
    <Empty
      icon={loading ? <SkeletonBlock shape="circle" className="size-5" /> : <CloudDownload />}
      title={loading ? <SkeletonBlock>{title}</SkeletonBlock> : title}
      actions={
        loading ? (
          <SkeletonBlock shape="rect" className="rounded-full [&>span]:flex">
            {action}
          </SkeletonBlock>
        ) : (
          action
        )
      }
    />
  );
  return loading ? (
    <LoadingSkeleton kind="cards" label={t("ui.noProfile.loading")}>
      <div aria-hidden="true" inert>
        {content}
      </div>
    </LoadingSkeleton>
  ) : (
    content
  );
}
