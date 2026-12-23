import { ArrowRightLeft, Globe2, Link2, Waypoints } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { tr } from "@/i18n/messages";
import {
  type ClashMode,
  canSelectProxyMode,
  type ProxyModeConfig,
  standardProxyMode,
} from "@/lib/proxy-mode";
import { cn } from "@/lib/utils";
import { Segmented } from "./Segmented";

export const proxyModes = [
  {
    value: "rule",
    get label() {
      return tr("ui.mode.rule");
    },
    icon: ArrowRightLeft,
    get description() {
      return tr("ui.mode.ruleDesc");
    },
  },
  {
    value: "global",
    get label() {
      return tr("ui.mode.global");
    },
    icon: Globe2,
    get description() {
      return tr("ui.mode.globalDesc");
    },
  },
  {
    value: "direct",
    get label() {
      return tr("ui.mode.direct");
    },
    icon: Waypoints,
    get description() {
      return tr("ui.mode.directDesc");
    },
  },
] as const;

type Props = {
  config?: ProxyModeConfig;
  onChange: (mode: ClashMode) => void;
  disabled: boolean;
  size?: "sm" | "md";
  chain?: { active?: boolean; disabled: boolean; toggle?: () => void };
};

export function ModeSwitch({ config, onChange, disabled, chain, size = "md" }: Props) {
  const { t } = useI18n();
  const active = standardProxyMode(config) ?? "";
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Segmented<ClashMode | "">
        aria-label={t("ui.mode.ariaLabel")}
        size={size}
        className="min-w-max flex-auto"
        value={active}
        options={proxyModes.map((option) => ({
          value: option.value,
          label: option.label,
          icon: option.icon,
          description: option.description,
          disabled: disabled || !canSelectProxyMode(config, option.value),
        }))}
        onChange={(value) => {
          if (value && value !== active) onChange(value);
        }}
      />
      {chain && (
        <Button
          type="button"
          variant="plain"
          aria-pressed={chain.active}
          disabled={chain.disabled}
          onClick={chain.toggle}
          className={cn(
            "flex shrink-0 items-center gap-1.5 rounded-full font-medium transition-[color,background-color,border-color,box-shadow,transform] motion-safe:active:scale-[0.97]",
            size === "sm" ? "h-9 px-3.5 text-xs" : "h-11 px-4 text-sm",
            chain.active
              ? "bg-primary text-primary-foreground shadow-pop"
              : "border bg-card text-muted-foreground hover:bg-muted hover:text-foreground classic:border-transparent classic:bg-muted",
          )}
        >
          <Link2 className="size-4" />
          {t("ui.mode.chain")}
        </Button>
      )}
    </div>
  );
}
