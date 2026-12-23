import { useState } from "react";
import { repositoryUrl } from "@/components/layout/PageLinks";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";

export function AboutHoprism() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const title = t("ui.pageLinks.about");
  const links = (items: [string, string][]) => (
    <div className="flex flex-wrap gap-x-3 gap-y-2 text-primary-text underline underline-offset-4">
      {items.map(([label, href]) => (
        <a key={href} href={href} target="_blank" rel="noreferrer">
          {label}
        </a>
      ))}
    </div>
  );
  return (
    <footer className="mt-4 flex justify-center">
      <Button
        variant="link"
        size="sm"
        className="text-muted-foreground hover:text-foreground pointer-coarse:h-11"
        aria-haspopup="dialog"
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
      >
        {title}
      </Button>
      {open && (
        <ModalDialog
          open
          compact
          title={title}
          onClose={close}
          disableOk
          cancelBtn={t("common.close")}
          onCancel={close}
          contentClassName="grid gap-3 text-sm"
        >
          {links([[t("ui.pageLinks.docs"), `${repositoryUrl}/tree/main/docs`]])}
          <h3 className="border-t pt-3 font-medium">{t("common.licenses")}</h3>
          <p>{t("ui.pageLinks.copyright")}</p>
          <p>{t("ui.pageLinks.licenseNotice")}</p>
          {links([
            ["GPL-3.0-only", "/LICENSE.txt"],
            ["Clash Verge Rev", "/LICENSE-Clash-Verge-Rev.txt"],
            ["zashboard", "/LICENSE-zashboard.txt"],
            [t("ui.pageLinks.thirdParty"), `${repositoryUrl}/blob/main/docs/THIRD-PARTY.md`],
          ])}
        </ModalDialog>
      )}
    </footer>
  );
}
