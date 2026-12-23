import { useI18n } from "../i18n/index.tsx";

declare const __HOPRISM_MARK_URL__: string;
export const markUrl =
  typeof __HOPRISM_MARK_URL__ === "string" ? __HOPRISM_MARK_URL__ : "/mark.svg";

export function Mark({ subtitle = false }: { subtitle?: boolean }) {
  const { t } = useI18n();
  return (
    <span className="hoprism-logo" aria-label={t("ui.brand.ariaLabel")} role="img">
      <img className="logo-mark" src={markUrl} alt="" width="32" height="32" />
      <span className="logo-type">
        <strong className="logo-text">Hoprism</strong>
        {subtitle && <span className="logo-subtitle">{t("ui.brand.subtitle")}</span>}
      </span>
    </span>
  );
}
