import { useId, useRef, useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { Field } from "@/components/panel/Field";
import { allowFakeIPHost, SourceNotice } from "@/components/profiles/SourceNotice";
import { Button } from "@/components/ui/Button";
import { FormDialogContent } from "@/components/ui/Dialog";
import { Input, InputUnit } from "@/components/ui/Input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { api, type Models, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import { useFormValidation } from "@/lib/form-validation";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import type { Profile, Input as ProfileInput } from "@/lib/queries/profiles";
import { useProfileDialog } from "@/views/ProfileDialog";
import { profileFieldKeys as fields, profileOptionSwitchKeys } from "@/views/ProfileDialogSkeleton";

const DEFAULT_UPDATE_INTERVAL = 1440;

function ProfileFormNotice({
  onClose,
  onAllow,
}: {
  onClose: () => void;
  onAllow?: (host: string) => void;
}) {
  const validation = useFormValidation();
  return <SourceNotice error={validation?.formError ?? null} onClose={onClose} onAllow={onAllow} />;
}

export default function ProfileViewer({
  initial,
  id,
  close,
  saved,
}: {
  initial: ProfileInput;
  id?: string;
  close: () => void;
  saved: (item?: Profile) => Promise<void>;
}) {
  const [draft, setDraft] = useState(initial);
  const { t } = useI18n();
  const formId = useId();
  const { backend } = useApp();
  const { isAdmin } = usePermissions();
  const [kind, setKind] = useState(id && !initial.url ? "local" : "remote");
  const { activity, setActivity } = useProfileDialog();
  const busy = activity !== null;
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<Error | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const options = draft.option ?? {};
  const remote = kind === "remote";
  const update = (changes: Partial<ProfileInput>) => {
    setError(null);
    setDraft((prev) => ({ ...prev, ...changes }));
  };
  const option = (changes: Partial<Models["ProfileOptions"]>) => {
    setError(null);
    setDraft((prev) => ({ ...prev, option: { ...prev.option, ...changes } }));
  };
  const allowUpdate = options.allow_auto_update ?? (!id || initial.interval > 0);

  async function submit(allowHost?: string) {
    if (lock.current) return;
    lock.current = true;
    setActivity("save");
    setError(null);
    try {
      if (allowHost) await allowFakeIPHost(allowHost);
      const url = remote ? draft.url.trim() : "";
      if (remote && !url) throw Error(t("ui.profiles.enterUrl"));
      const urlChanged = Boolean(remote && url !== initial.url);
      const body: ProfileInput = {
        ...draft,
        url,
        name:
          draft.name.trim() ||
          t(remote ? "ui.profiles.defaultRemoteName" : "ui.profiles.defaultLocalName"),
        content: urlChanged ? "" : draft.content,
        interval: remote ? draft.interval : 0,
        option: remote ? { ...options, allow_auto_update: allowUpdate } : undefined,
        ...(id
          ? {
              revision: initial.revision,
              preserveContent: !urlChanged,
            }
          : {}),
      };
      let item: Profile | undefined;
      if (id)
        await value(
          api.PUT("/backends/{backend}/profiles/{id}", { ...sourceRequest(backend, { id }), body }),
        );
      else
        item = await value(
          api.POST("/backends/{backend}/profiles", { ...sourceRequest(backend), body }),
        );
      await saved(item);
      close();
    } catch (problem) {
      setError(problem as Error);
    } finally {
      lock.current = false;
      setActivity(null);
    }
  }

  return (
    <FormDialogContent
      title={id ? t("ui.profiles.editTitle") : t("ui.profiles.createTitle")}
      okBtn={t("ui.profiles.save")}
      cancelBtn={t("common.cancel")}
      onCancel={close}
      onOk={() => form.current?.requestSubmit()}
      loading={busy}
    >
      <ValidatedForm
        className="profile-form"
        ref={form}
        serverError={error}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label={t(fields.type)} layout="stacked" htmlFor={`${formId}-profile-type-select`}>
          <Select
            value={kind}
            onValueChange={(next) => {
              setKind(next);
              setError(null);
            }}
          >
            <SelectTrigger id={`${formId}-profile-type-select`} className="w-full" autoFocus>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="remote">{t("ui.profiles.remote")}</SelectItem>
              <SelectItem value="local">{t("ui.profiles.local")}</SelectItem>
            </SelectContent>
          </Select>
        </Field>

        <Field
          name="name"
          label={t(fields.name)}
          layout="stacked"
          htmlFor={`${formId}-profile-name-input`}
        >
          <Input
            id={`${formId}-profile-name-input`}
            autoComplete="off"
            autoCorrect="off"
            value={draft.name}
            onChange={(event) => update({ name: event.target.value })}
          />
        </Field>

        <Field
          label={t(fields.description)}
          layout="stacked"
          htmlFor={`${formId}-profile-desc-input`}
        >
          <Input
            id={`${formId}-profile-desc-input`}
            autoComplete="off"
            autoCorrect="off"
            value={draft.desc ?? ""}
            onChange={(event) => update({ desc: event.target.value })}
          />
        </Field>

        {!remote && !id && (
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => fileInput.current?.click()}>
              {t("baseline.chooseFile")}
            </Button>
            <input
              ref={fileInput}
              hidden
              type="file"
              aria-label={t("baseline.chooseFile")}
              accept=".yaml,.yml,.txt"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                if (file.size > 8 * 1024 * 1024) {
                  setError(Error(t("ui.profiles.fileTooLarge")));
                  return;
                }
                setActivity("edit");
                try {
                  const content = await file.text();
                  setFileName(file.name);
                  setError(null);
                  setDraft((prev) => ({
                    ...prev,
                    content,
                    name: prev.name || file.name,
                  }));
                } catch (problem) {
                  setError(problem as Error);
                } finally {
                  setActivity(null);
                }
              }}
            />
            <span className="truncate text-sm text-muted-foreground">{fileName}</span>
          </div>
        )}

        {remote && (
          <>
            <Field
              name="url"
              label={t(fields.url)}
              required={remote}
              layout="stacked"
              htmlFor={`${formId}-profile-url-input`}
            >
              <Textarea
                id={`${formId}-profile-url-input`}
                rows={2}
                required={remote}
                dir="ltr"
                autoComplete="off"
                autoCorrect="off"
                value={draft.url}
                onChange={(event) => update({ url: event.target.value })}
              />
            </Field>

            <Field
              label={t(fields.interval)}
              layout="stacked"
              htmlFor={`${formId}-profile-interval-input`}
            >
              <InputUnit
                id={`${formId}-profile-interval-input`}
                unit={t("ui.profiles.unitMinutes")}
                type="number"
                min={0}
                max={525600}
                aria-describedby={
                  draft.interval > 0 && draft.interval < DEFAULT_UPDATE_INTERVAL
                    ? `${formId}-profile-interval-hint`
                    : undefined
                }
                value={draft.interval || ""}
                onChange={(event) => update({ interval: Number(event.target.value) })}
              />
              {draft.interval > 0 && draft.interval < DEFAULT_UPDATE_INTERVAL && (
                <p
                  id={`${formId}-profile-interval-hint`}
                  className="text-xs text-warning-foreground"
                >
                  {t("ui.profiles.intervalHint", { minutes: DEFAULT_UPDATE_INTERVAL })}
                </p>
              )}
            </Field>

            {profileOptionSwitchKeys
              .filter(([key]) => key === "allow_auto_update")
              .map(([key, label]) => (
                <div
                  key={key}
                  className="profile-option-row flex items-center justify-between py-1"
                >
                  <label htmlFor={`${formId}-option-${key}`} className="text-sm text-foreground">
                    {t(label)}
                  </label>
                  <Switch
                    id={`${formId}-option-${key}`}
                    checked={options[key] ?? allowUpdate}
                    onCheckedChange={(checked) => option({ [key]: checked })}
                  />
                </div>
              ))}

            <Disclosure
              title={t("controller.moreOptions")}
              defaultOpen={Boolean(
                options.user_agent ||
                  options.timeout_seconds ||
                  options.with_proxy ||
                  options.self_proxy ||
                  options.danger_accept_invalid_certs,
              )}
            >
              <div className="stack">
                <Field
                  label={t(fields.userAgent)}
                  layout="stacked"
                  htmlFor={`${formId}-profile-ua-input`}
                >
                  <Input
                    id={`${formId}-profile-ua-input`}
                    autoComplete="off"
                    autoCorrect="off"
                    placeholder="Hoprism (Mihomo)"
                    value={options.user_agent ?? ""}
                    onChange={(event) => option({ user_agent: event.target.value })}
                  />
                </Field>

                <Field
                  label={t(fields.timeout)}
                  layout="stacked"
                  htmlFor={`${formId}-profile-timeout-input`}
                >
                  <InputUnit
                    id={`${formId}-profile-timeout-input`}
                    unit={t("ui.profiles.unitSeconds")}
                    type="number"
                    min={1}
                    max={300}
                    placeholder="60"
                    inputClassName="pr-10"
                    value={options.timeout_seconds ?? ""}
                    onChange={(event) =>
                      option({
                        timeout_seconds:
                          event.target.value === "" ? undefined : Number(event.target.value),
                      })
                    }
                  />
                </Field>

                {profileOptionSwitchKeys
                  .filter(([key]) => key !== "allow_auto_update")
                  .map(([key, label]) => (
                    <div
                      key={key}
                      className="profile-option-row flex items-center justify-between py-1"
                    >
                      <label
                        htmlFor={`${formId}-option-${key}`}
                        className="text-sm text-foreground"
                      >
                        {t(label)}
                      </label>
                      <Switch
                        id={`${formId}-option-${key}`}
                        checked={options[key] ?? false}
                        onCheckedChange={(checked) => {
                          option({
                            ...(checked && key === "with_proxy"
                              ? { self_proxy: false }
                              : checked && key === "self_proxy"
                                ? { with_proxy: false }
                                : {}),
                            [key]: checked,
                          });
                        }}
                      />
                    </div>
                  ))}
              </div>
            </Disclosure>
          </>
        )}

        <ProfileFormNotice
          onClose={() => setError(null)}
          onAllow={isAdmin ? (host) => void submit(host) : undefined}
        />
      </ValidatedForm>
    </FormDialogContent>
  );
}
