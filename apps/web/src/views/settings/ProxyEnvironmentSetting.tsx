import { Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SettingItem } from "@/components/settings/SettingComp";
import { IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { useI18n } from "@/i18n";
import { useApp } from "@/lib/queries/context";
import { updatePreferences, useSettings } from "@/lib/queries/settings";
import { shellOptions } from "./proxy-access";
import { copyProxyEnvironment } from "./read-mixed-proxy-address";

export function ProxyEnvironmentSetting() {
  const { t } = useI18n();
  const { backend, notice } = useApp();
  const prefs = useSettings();
  const [saving, setSaving] = useState(false);
  const active = useRef<AbortController | null>(null);
  const [copying, setCopying] = useState(false);
  useEffect(() => () => active.current?.abort(), []);
  const fallback = navigator.platform.startsWith("Win") ? "powershell" : "bash";
  const shell =
    shellOptions.find((option) => option.value === prefs.data?.env_type)?.value ?? fallback;

  async function copy() {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setCopying(true);
    try {
      await copyProxyEnvironment(backend, shell, request.signal, {
        unavailable: t("cfg.clipboardUnavailable"),
        denied: t("cfg.clipboardDenied"),
      });
      if (!request.signal.aborted) notice(t("cfg.copySuccess"));
    } catch (error) {
      if (!request.signal.aborted)
        notice(error instanceof Error ? error.message : t("cfg.copyFailed"), "error");
    } finally {
      if (active.current === request) active.current = null;
      if (!request.signal.aborted) setCopying(false);
    }
  }
  async function saveShell(next: string) {
    setSaving(true);
    try {
      await updatePreferences({ env_type: next });
    } catch (error) {
      notice(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setSaving(false);
    }
  }
  const disabled = !prefs.data || saving;
  return (
    <SettingItem
      name="envType"
      label={t("cfg.labelCopyEnvType")}
      accessory={
        <IconBtn
          bare
          label={t("cfg.copyProxyEnv")}
          onClick={copy}
          disabled={disabled}
          aria-disabled={copying || undefined}
        >
          <Copy />
        </IconBtn>
      }
    >
      <Choice
        aria-label={t("cfg.labelCopyEnvType")}
        options={shellOptions}
        value={shell}
        disabled={disabled || copying}
        onValueChange={saveShell}
      />
    </SettingItem>
  );
}
