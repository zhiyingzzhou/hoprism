import { Download, Save, Upload } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Disclosure } from "@/components/Disclosure";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Panel } from "@/components/panel/Panel";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { api, type Models, qc, value } from "@/lib/api";
import { readDeviceValue, writeDeviceValue } from "@/lib/device-settings";
import { download } from "@/lib/format";
import { tileOrder, tiles } from "@/lib/preferences";
import { useAction, useApp } from "@/lib/queries/context";
import { useSettings } from "@/lib/queries/settings";
import { resolveSkin, skinOptions } from "@/lib/skins";

import { anchor, catalog, helpText, isPersonalPreferenceSection } from "./catalog";
import { MiscPreferenceFields } from "./MiscPreferenceFields";
import { HotkeyPreferenceFields, ThemePreferenceFields } from "./PersonalPreferenceFields";
import { PreferencesPanelSkeleton } from "./SettingsSkeleton";
import { usePreferenceDraft } from "./usePreferenceDraft";
import { useSettingFocus } from "./useSettingFocus";

type Changes = Models["Preferences"];

export default function Preferences() {
  const { t } = useI18n();
  const ask = useConfirmation();
  const shared = useSettings(),
    action = useAction(),
    { notice } = useApp();
  const editor = usePreferenceDraft(shared.data);
  const { values: prefs, change } = editor;
  const [address, setAddress] = useState(() => readDeviceValue("hoprism.autoSettingsUrl") || ""),
    [automatic, setAutomatic] = useState(() => !!readDeviceValue("hoprism.autoSettingsUrl"));
  const file = useRef<HTMLInputElement>(null);
  const validateRef = useRef<(() => boolean) | null>(null);
  const section = useSettingFocus(!shared.isPending);
  const [personal, setPersonal] = useState(isPersonalPreferenceSection(section));
  const [importOpen, setImportOpen] = useState(section === "import");
  useLayoutEffect(() => {
    setPersonal(isPersonalPreferenceSection(section));
    setImportOpen(section === "import");
  }, [section]);
  async function replace(document: Changes, sourceAddress?: string) {
    await value(api.PUT("/settings", { body: document }));
    if (sourceAddress) {
      const remembered = writeDeviceValue("hoprism.importedPrefs", JSON.stringify(document));
      if (
        automatic &&
        (!remembered || !writeDeviceValue("hoprism.autoSettingsUrl", sourceAddress))
      ) {
        writeDeviceValue("hoprism.autoSettingsUrl", null);
        setAutomatic(Boolean(readDeviceValue("hoprism.autoSettingsUrl")));
        notice(t("pref.importAutoCheckSaveFailed"), "warning");
      }
    }
    await qc.invalidateQueries({ queryKey: ["settings"] });
    editor.reset();
  }
  async function loadFile(input: File) {
    if (input.size > 65536) throw Error(t("pref.importTooLarge"));
    const { readPreferences } = await import("../preference-import");
    const text = await input.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw Error(t("pref.invalidFile"));
    }
    const document = readPreferences(parsed);
    if (await ask({ message: t("pref.replaceLocalConfirm"), tone: "destructive" }))
      await replace(document);
  }
  const order = tileOrder(prefs.tileOrder),
    hidden = Array.isArray(prefs.hiddenTiles) ? prefs.hiddenTiles : [];
  if (!shared.data)
    return shared.isLoading ? (
      <PreferencesPanelSkeleton section={section} />
    ) : (
      <Panel title={t("cfg.tabPreferences")} bodyClassName="stack">
        <Issue error={shared.error} />
        <Button variant="outline" onClick={() => void shared.refetch()}>
          {t("settings.reload")}
        </Button>
      </Panel>
    );
  return (
    <Panel title={t("cfg.tabPreferences")} bodyClassName="stack">
      <Issue error={shared.error} />
      <ValidatedForm
        className="stack"
        validateRef={validateRef}
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="form-grid">
          <Field label={catalog.skin.label} layout="stacked">
            <Choice
              size="default"
              id={anchor("skin")}
              aria-label={catalog.skin.label}
              options={skinOptions.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
              value={resolveSkin(prefs.skin)}
              onValueChange={(skin) => change({ skin })}
            />
          </Field>
          <Field label={t("pref.themeMode")} layout="stacked">
            <Choice
              size="default"
              id={anchor("themeMode")}
              value={
                prefs.theme === "light" || prefs.theme === "dark" || prefs.theme === "system"
                  ? prefs.theme
                  : "system"
              }
              onValueChange={(choice) => change({ theme: choice })}
              aria-label={t("pref.themeMode")}
              options={
                [
                  { value: "light", label: t("pref.themeLight") },
                  { value: "dark", label: t("pref.themeDark") },
                  { value: "system", label: t("pref.themeSystem") },
                ] as const
              }
            />
          </Field>
        </div>
        <MiscPreferenceFields editor={editor} />
        <div className="surface-inset space-y-1 p-3.5">
          <div className="text-sm font-medium text-foreground">{t("pref.keyboardNavTitle")}</div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("pref.keyboardNavDesc")}
          </p>
        </div>
        <Disclosure
          open={personal}
          onOpenChange={setPersonal}
          title={t("pref.personalizationTitle")}
        >
          <div className="stack">
            <ThemePreferenceFields {...editor} />
            <HotkeyPreferenceFields {...editor}>
              <label>
                <Checkbox
                  id={anchor("gestures")}
                  checked={prefs.swipeInPages !== false}
                  onCheckedChange={(swipeInPages) => change({ swipeInPages })}
                />
                {t("pref.swipeInPages")}
              </label>
              <label>
                <Checkbox
                  checked={prefs.swipeInTabs === true}
                  disabled={prefs.swipeInPages === false}
                  onCheckedChange={(swipeInTabs) => change({ swipeInTabs })}
                />
                {t("pref.swipeInTabs")}
              </label>
            </HotkeyPreferenceFields>
            <div className="grid gap-2">
              <span className="text-sm font-semibold text-foreground">
                {t("pref.overviewTiles")}
              </span>
              <InsetList aria-label={t("pref.overviewTiles")}>
                {order.map((key, index) => (
                  <InsetListItem key={key}>
                    <label className="min-w-0 flex-1 text-sm">
                      <Checkbox
                        checked={!hidden.includes(key)}
                        onCheckedChange={() =>
                          change({
                            hiddenTiles: hidden.includes(key)
                              ? hidden.filter((item) => item !== key)
                              : [...hidden, key],
                          })
                        }
                      />
                      {tiles[key]}
                    </label>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!index}
                      aria-label={t("settings.layoutMoveUp", { label: tiles[key] })}
                      onClick={() => {
                        const next = [...order];
                        const prev = next[index - 1];
                        const curr = next[index];
                        if (prev && curr) {
                          next[index - 1] = curr;
                          next[index] = prev;
                          change({ tileOrder: next });
                        }
                      }}
                    >
                      {t("pref.moveUp")}
                    </Button>
                  </InsetListItem>
                ))}
              </InsetList>
            </div>
            <label>
              <Checkbox
                checked={prefs.maintenance !== false}
                onCheckedChange={(checked) => change({ maintenance: checked })}
              />
              {t("pref.showMaintenance")}
            </label>
          </div>
        </Disclosure>
        <Disclosure
          open={importOpen}
          onOpenChange={setImportOpen}
          title={t("pref.importFromUrlTitle")}
        >
          <div className="stack">
            <Field label={t("pref.hostedJsonUrl")} layout="stacked">
              <Input
                id={anchor("import")}
                placeholder="/hoprism-settings.json"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
            </Field>
            <p className="text-xs leading-relaxed text-muted-foreground">{helpText.import}</p>
            <label>
              <Checkbox
                checked={automatic}
                onCheckedChange={(checked) => {
                  if (
                    !checked &&
                    readDeviceValue("hoprism.autoSettingsUrl") &&
                    !writeDeviceValue("hoprism.autoSettingsUrl", null)
                  ) {
                    notice(t("pref.disableAutoCheckFailed"), "warning");
                    return;
                  }
                  setAutomatic(checked);
                }}
              />
              {t("pref.checkFileOnNextOpen")}
            </label>
            <Button
              variant="outline"
              disabled={action.isPending || !address.trim()}
              onClick={() =>
                action.mutate({
                  run: async () => {
                    const { fromAddress } = await import("../preference-import");
                    const imported = await fromAddress(address, AbortSignal.timeout(8000));
                    if (
                      !(await ask({ message: t("pref.replaceSharedConfirm"), tone: "destructive" }))
                    )
                      return;
                    await replace(imported, address);
                  },
                  keys: [],
                })
              }
            >
              {t("pref.loadSettingsFile")}
            </Button>
          </div>
        </Disclosure>
      </ValidatedForm>
      <div className="tools flush">
        <Button
          disabled={action.isPending || !shared.data}
          onClick={() => {
            if (validateRef.current && !validateRef.current()) return;
            action.mutate({
              run: editor.save,
              success: t("pref.syncedToServer"),
              keys: [],
            });
          }}
        >
          <Save />
          {t("pref.saveSettings")}
        </Button>
        <Button
          variant="outline"
          onClick={async () => {
            try {
              const { readPreferences } = await import("../preference-import");
              const document = readPreferences(prefs);
              download("hoprism-settings.json", JSON.stringify(document));
            } catch (problem) {
              notice((problem as Error).message, "error");
            }
          }}
        >
          <Download />
          {t("pref.exportSettings")}
        </Button>
        <Button variant="outline" disabled={action.isPending} onClick={() => file.current?.click()}>
          <Upload />
          {t("pref.importSettings")}
        </Button>
        <input
          type="file"
          hidden
          accept="application/json,.json"
          ref={file}
          onChange={(event) => {
            const input = event.target.files?.[0];
            event.target.value = "";
            if (input) action.mutate({ run: () => loadFile(input), keys: [] });
          }}
        />
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{helpText.preferenceBackup}</p>
    </Panel>
  );
}
