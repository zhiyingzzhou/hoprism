import { ClipboardPaste, FileCode2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import { Textarea } from "@/components/ui/Textarea";
import { useI18n } from "@/i18n";
import { type Models, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import { saveBaseline } from "@/lib/queries/profiles";

const MAX_BASELINE_BYTES = 8 * 1024 * 1024;

const OFFICIAL_MINIMAL_TEMPLATE = [
  "mixed-port: 7890",
  "allow-lan: true",
  "external-controller: 0.0.0.0:9090",
  'secret: ""',
  "mode: rule",
  "rules:",
  "  - MATCH,DIRECT",
  "",
].join("\n");

export function BaselineDialog({
  open,
  mode,
  version,
  onClose,
  onSaved,
}: {
  open: boolean;
  mode: "initial" | "update" | "preview" | "activate";
  version?: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { t } = useI18n();
  const { backend, notice } = useApp();
  const [content, setContent] = useState("");
  const [fileName, setFileName] = useState("");
  const [templateUsed, setTemplateUsed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const resetKey = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      resetKey.current = null;
      return;
    }
    if (resetKey.current === mode) return;
    resetKey.current = mode;
    setContent("");
    setFileName("");
    setTemplateUsed(false);
    setSaved(false);
    setError(null);
  }, [open, mode]);

  async function loadFile(file: File) {
    if (file.size > MAX_BASELINE_BYTES) {
      setError(Error(t("baseline.tooLarge")));
      return;
    }
    try {
      const text = await file.text();
      setContent(text);
      setFileName(file.name);
      setTemplateUsed(false);
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure : Error(t("baseline.readError")));
    }
  }

  async function pasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setError(Error(t("baseline.clipboardEmpty")));
        return;
      }
      setContent(text);
      setFileName("");
      setTemplateUsed(false);
      setError(null);
    } catch {
      setError(Error(t("baseline.clipboardDenied")));
    }
  }

  async function handleSave() {
    if (saving || (!saved && (!version || !content.trim()))) return;
    setSaving(true);
    setError(null);
    const queryKey = sourceQueryKey("state", backend);
    try {
      if (!saved && version) {
        await saveBaseline(backend, version, content);
        void qc.invalidateQueries({ queryKey: ["fleet-overview"] });
      }
      await qc.invalidateQueries({ queryKey });
      const state = qc.getQueryState<Models["State"]>(queryKey);
      if (state?.isInvalidated || state?.status !== "success" || !state.data?.hasBaseline) {
        setSaved(true);
        return;
      }
      if (mode !== "activate") notice(t("baseline.savedNotice"));
      onSaved?.();
      onClose();
    } catch (failure) {
      void qc.invalidateQueries({ queryKey });
      setError(failure instanceof Error ? failure : Error(t("baseline.saveError")));
    } finally {
      setSaving(false);
    }
  }

  const title = mode === "update" ? t("baseline.titleUpdate") : t("baseline.titleInitial");

  return (
    <ModalDialog
      height="tall"
      open={open}
      title={title}
      okBtn={
        saved
          ? t("common.retry")
          : mode === "activate"
            ? t("baseline.saveAndActivate")
            : mode === "preview"
              ? t("baseline.saveAndPreview")
              : t("baseline.saveAction")
      }
      cancelBtn={t(saved ? "common.close" : "common.cancel")}
      okDisabled={!saved && (!version || !content.trim())}
      loading={saving}
      onCancel={onClose}
      onClose={() => !saving && onClose()}
      onOk={() => void handleSave()}
    >
      {saved ? (
        <Notice tone="warning">{t("baseline.refreshFailed")}</Notice>
      ) : (
        <div className="stack">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {mode === "update" ? t("baseline.descUpdate") : t("baseline.descInitial")}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => pickerRef.current?.click()}
            >
              <Upload aria-hidden />
              {t("baseline.chooseFile")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => void pasteClipboard()}
            >
              <ClipboardPaste aria-hidden />
              {t("baseline.pasteClipboard")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setContent(OFFICIAL_MINIMAL_TEMPLATE);
                setFileName("");
                setTemplateUsed(true);
                setError(null);
              }}
            >
              <FileCode2 aria-hidden />
              {t("baseline.useTemplate")}
            </Button>
            {fileName && (
              <span className="truncate text-xs text-muted-foreground">
                {t("baseline.loadedFile", { name: fileName })}
              </span>
            )}
          </div>

          <input
            hidden
            ref={pickerRef}
            type="file"
            accept=".yaml,.yml"
            aria-label={t("baseline.filePickerLabel")}
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              event.target.value = "";
              if (chosen) void loadFile(chosen);
            }}
          />

          {templateUsed && (
            <Notice tone="info">
              {t("baseline.templateNoticePrefix")} <code>docker-compose.mihomo.yml</code>{" "}
              {t("baseline.templateNoticeSuffix")}
            </Notice>
          )}

          <Field label={t("baseline.yamlLabel")} layout="stacked" hint={t("baseline.yamlHint")}>
            <Textarea
              dir="ltr"
              spellCheck={false}
              disabled={saving}
              value={content}
              placeholder="mixed-port: 7890&#10;external-controller: 0.0.0.0:9090&#10;mode: rule&#10;rules:&#10;  - MATCH,DIRECT"
              className="min-h-56 font-mono text-xs leading-relaxed"
              onChange={(event) => {
                setContent(event.target.value);
                setError(null);
              }}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes("Files")) event.preventDefault();
              }}
              onDrop={(event) => {
                const dropped = event.dataTransfer.files?.[0];
                if (!dropped) return;
                event.preventDefault();
                void loadFile(dropped);
              }}
            />
          </Field>

          <Issue error={error} />
        </div>
      )}
    </ModalDialog>
  );
}
