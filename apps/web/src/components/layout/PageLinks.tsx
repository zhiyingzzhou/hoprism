import { CircleHelp, Github, MessageSquare, Scale, Settings } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";

const license = "GPL-3.0-only";
const copyright = "© 2026 Hoprism Contributors";
const repository = "https://github.com/zhiyingzzhou/hoprism";
const localLicenses = [
  [license, "/LICENSE.txt"],
  ["Clash Verge Rev", "/LICENSE-Clash-Verge-Rev.txt"],
  ["zashboard", "/LICENSE-zashboard.txt"],
] as const;

export function PageLinks({ settings, loading }: { settings: boolean; loading?: boolean }) {
  const { t } = useI18n();
  const [licensesOpen, setLicensesOpen] = useState(false);
  const closeLicenses = () => setLicensesOpen(false);
  const links = [
    [t("ui.pageLinks.docs"), `${repository}/tree/main/docs`, CircleHelp],
    [t("ui.pageLinks.issues"), `${repository}/issues`, MessageSquare],
    ["Hoprism GitHub", repository, Github],
  ] as const;
  return (
    // biome-ignore lint/a11y/useSemanticElements: link action group
    <div role="group" aria-label={t("ui.pageLinks.ariaLabel")} className="page-links">
      {links.map(([name, url, Icon]) => (
        <IconBtn key={url} bare asChild label={name}>
          <a href={url} target="_blank" rel="noreferrer">
            <Icon aria-hidden />
          </a>
        </IconBtn>
      ))}
      {loading ? (
        <SkeletonBlock shape="circle" className="size-8" />
      ) : (
        <IconBtn
          bare
          label={t("common.licenses")}
          aria-haspopup="dialog"
          onClick={() => setLicensesOpen(true)}
        >
          <Scale aria-hidden />
        </IconBtn>
      )}
      {licensesOpen && (
        <ModalDialog
          open
          compact
          title={t("common.licenses")}
          onClose={closeLicenses}
          disableOk
          cancelBtn={t("common.close")}
          onCancel={closeLicenses}
          contentClassName="grid gap-3 text-sm"
        >
          <p>{copyright}</p>
          <p>{t("ui.pageLinks.licenseNotice")}</p>
          <div className="flex flex-wrap gap-3 text-primary-text underline underline-offset-4">
            {localLicenses.map(([label, href]) => (
              <a key={href} href={href} target="_blank" rel="noreferrer">
                {label}
              </a>
            ))}
            <a
              href={`${repository}/blob/main/docs/THIRD-PARTY.md`}
              target="_blank"
              rel="noreferrer"
            >
              {t("ui.pageLinks.thirdParty")}
            </a>
          </div>
        </ModalDialog>
      )}
      {settings && (
        <IconBtn bare asChild label={t("ui.pageLinks.goSettings")} tooltip={t("nav./settings")}>
          <Link to="/settings">
            <Settings aria-hidden />
          </Link>
        </IconBtn>
      )}
    </div>
  );
}
