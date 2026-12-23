import { Github, MessageSquare, Settings } from "lucide-react";
import { Link } from "react-router-dom";
import { IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";

export const repositoryUrl = "https://github.com/zhiyingzzhou/hoprism";

export function PageLinks({ settings }: { settings: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <IconBtn bare asChild label={t("ui.pageLinks.issues")}>
        <a href={`${repositoryUrl}/issues`} target="_blank" rel="noreferrer">
          <MessageSquare aria-hidden />
        </a>
      </IconBtn>
      <IconBtn bare asChild label={t("ui.pageLinks.project")}>
        <a href={repositoryUrl} target="_blank" rel="noreferrer">
          <Github aria-hidden />
        </a>
      </IconBtn>
      {settings && (
        <IconBtn bare asChild label={t("ui.pageLinks.goSettings")} tooltip={t("nav./settings")}>
          <Link to="/settings">
            <Settings aria-hidden />
          </Link>
        </IconBtn>
      )}
    </>
  );
}
