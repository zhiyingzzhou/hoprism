import { Command, Menu, Server, UserRound } from "lucide-react";
import { type Ref, useId } from "react";
import { Mark } from "@/components/BrandMark";
import { IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { useI18n } from "@/i18n";
import type { Backend } from "@/lib/api";
import { commandShortcut } from "@/lib/format";

type Props = {
  backend: Backend;
  backends: Backend[];
  openCommands: (trigger: HTMLButtonElement) => void;
  selectBackend: (id: string) => void;
  manageBackends?: () => void;
  openNavigation: () => void;
  navigationOpen: boolean;
  compact: boolean;
  navigationTrigger: Ref<HTMLButtonElement>;
  accountLabel?: string;
  onOpenAccount?: () => void;
};

export function LayoutTools({
  backend,
  backends,
  openCommands,
  selectBackend,
  manageBackends,
  openNavigation,
  navigationOpen,
  navigationTrigger,
  compact,
  accountLabel,
  onOpenAccount,
}: Props) {
  const selectionId = useId();
  const { t } = useI18n();
  return (
    // biome-ignore lint/a11y/useSemanticElements: workspace header toolbar group
    <div className="topbar" role="group" aria-label={t("ui.tools.ariaLabel")}>
      <div className="mobile-brand">
        <IconBtn
          ref={navigationTrigger}
          bare
          size="navigation"
          className="[&_svg]:size-5"
          label={t("nav.open")}
          tooltip={false}
          aria-haspopup="dialog"
          aria-expanded={navigationOpen}
          aria-controls={navigationOpen ? "navigation-drawer" : undefined}
          onClick={openNavigation}
        >
          <Menu aria-hidden="true" />
        </IconBtn>
        <Mark />
      </div>
      <div className="workspace-actions">
        {compact && (
          <IconBtn
            bare
            size="rail"
            className="workspace-action-btn"
            label={t("nav.shortcut")}
            tooltip={`${t("nav.shortcut")} (${commandShortcut()})`}
            onClick={(event) => openCommands(event.currentTarget)}
          >
            <Command aria-hidden="true" />
          </IconBtn>
        )}
        <Choice
          size="workspace"
          className="backend-select"
          contentClassName="backend-options"
          aria-label={t("nav.backendLabel")}
          data-tooltip-content={compact ? backend.name : undefined}
          aria-describedby={selectionId}
          value={backend.id}
          triggerIcon={<Server className="backend-symbol" aria-hidden="true" />}
          onValueChange={(value) =>
            value === "__manage__" ? manageBackends?.() : selectBackend(value)
          }
          options={[
            ...backends.map(({ id, name }) => ({ value: id, label: name })),
            ...(manageBackends ? [{ value: "__manage__", label: t("nav.manageBackends") }] : []),
          ]}
        />
        <span id={selectionId} className="sr-only">
          {backend.name}
        </span>
        {onOpenAccount && (
          <IconBtn
            bare
            size={compact ? "rail" : "compact"}
            className="workspace-action-btn"
            label={accountLabel || t("account.title")}
            aria-haspopup="dialog"
            onClick={onOpenAccount}
          >
            <UserRound aria-hidden="true" />
          </IconBtn>
        )}
      </div>
    </div>
  );
}
