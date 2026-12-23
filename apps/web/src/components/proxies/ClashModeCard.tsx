import { Info } from "lucide-react";
import { ModeSwitch, proxyModes } from "@/components/panel/ModeSwitch";
import { useI18n } from "@/i18n";
import { type ClashMode, type ProxyModeConfig, standardProxyMode } from "@/lib/proxy-mode";

export function ClashModeCard({
  config,
  onChangeMode,
  disabled,
  onChain,
}: {
  config?: ProxyModeConfig;
  onChangeMode: (mode: ClashMode) => void;
  disabled: boolean;
  onChain?: () => void;
}) {
  const { t } = useI18n();
  const mode = standardProxyMode(config);
  const active = proxyModes.find(({ value }) => value === mode);
  return (
    <div className="home-mode-card">
      <ModeSwitch
        config={config}
        disabled={disabled}
        onChange={onChangeMode}
        chain={{ disabled: !onChain || disabled || active?.value === "direct", toggle: onChain }}
      />
      <p className="home-mode-description">
        <Info size={17} />
        {active?.description ?? (config?.mode || t("ui.clashMode.notLoaded"))}
      </p>
    </div>
  );
}
