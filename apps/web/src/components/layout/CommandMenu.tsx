import { Monitor, Moon, Sun } from "lucide-react";
import type { RefObject } from "react";
import { useNavigate } from "react-router-dom";
import { items } from "@/components/layout/LayoutSidebar";
import { proxyModes } from "@/components/panel/ModeSwitch";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/Command";
import { type TranslationKey, useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { canSelectProxyMode, type ProxyModeConfig, standardProxyMode } from "@/lib/proxy-mode";
import { useAction, useApp } from "@/lib/queries/context";
import { patchRuntimeConfig, supportsRuntimeConfig, useCore } from "@/lib/queries/core";
import { updatePreferences, useSettings } from "@/lib/queries/settings";
import { shortcutList } from "@/lib/shortcuts";

const themes = [
  ["light", "ui.theme.light", Sun],
  ["dark", "ui.theme.dark", Moon],
  ["system", "ui.theme.systemFollow", Monitor],
] as const;

export default function CommandMenu({
  close,
  opener,
  order,
}: {
  close: () => void;
  opener: RefObject<HTMLElement | null>;
  order: string[];
}) {
  const navigate = useNavigate();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const { t } = useI18n();
  const settings = useSettings();
  const compatible = supportsRuntimeConfig(backend) && canOperate(backend.id);
  const config = useCore<ProxyModeConfig>("config", false, compatible);
  const currentMode = standardProxyMode(config.data);
  const action = useAction();
  const shortcuts = shortcutList(order, settings.data?.keyboardShortcuts);
  return (
    <CommandDialog
      open
      label={t("ui.command.title")}
      description={t("ui.command.description")}
      returnFocusTo={opener}
      onOpenChange={(open) => {
        if (!open && !action.isPending) close();
      }}
    >
      <CommandInput placeholder={t("ui.command.searchPlaceholder")} />
      <CommandList>
        <CommandEmpty>{t("ui.command.empty")}</CommandEmpty>
        <CommandGroup heading={t("ui.command.pagesGroup")}>
          {order.map((path, index) => {
            const item = items.find((entry) => entry.path === path);
            if (!item) return null;
            const itemLabel = t(`nav.${item.path}` as TranslationKey);
            const hint =
              settings.data?.shortcuts !== false &&
              shortcuts.find((entry) => entry.action === `page:${index + 1}`)?.key;
            return (
              <CommandItem
                key={path}
                value={itemLabel}
                disabled={action.isPending}
                onSelect={() => {
                  navigate(path);
                  close();
                }}
              >
                <item.icon aria-hidden />
                {itemLabel}
                {hint && (
                  <kbd aria-hidden className="shortcut-key">
                    {hint}
                  </kbd>
                )}
              </CommandItem>
            );
          })}
        </CommandGroup>
        {compatible && (
          <CommandGroup heading={t("ui.command.proxyModeGroup")}>
            {proxyModes.map(({ value: mode, label, icon: Icon }) => {
              const modeItemLabel = t("ui.command.modeItem", { label });
              return (
                <CommandItem
                  key={mode}
                  value={modeItemLabel}
                  disabled={
                    !config.data?.mode || action.isPending || !canSelectProxyMode(config.data, mode)
                  }
                  onSelect={() => {
                    if (currentMode === mode) return close();
                    action.mutate(
                      { run: () => patchRuntimeConfig(backend, { mode }), keys: [] },
                      { onSettled: close },
                    );
                  }}
                >
                  <Icon aria-hidden />
                  {modeItemLabel}
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
        <CommandGroup heading={t("ui.command.themeGroup")}>
          {themes.map(([theme, labelKey, Icon]) => {
            const label = t(labelKey);
            return (
              <CommandItem
                key={theme}
                value={label}
                disabled={!settings.data || action.isPending}
                onSelect={() => {
                  if ((settings.data?.theme ?? "system") === theme) return close();
                  action.mutate(
                    { run: () => updatePreferences({ theme }), keys: [] },
                    { onSettled: close },
                  );
                }}
              >
                <Icon aria-hidden />
                {label}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
