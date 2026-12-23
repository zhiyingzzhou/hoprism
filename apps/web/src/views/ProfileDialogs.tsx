import { ClipboardPaste, Maximize2, Minimize2, Paintbrush, RotateCcw } from "lucide-react";
import type { editor } from "monaco-editor/editor";
import { QRCodeSVG } from "qrcode.react";
import { Suspense, useEffect, useRef, useState } from "react";
import { Issue } from "@/components/panel/Empty";
import { Button, IconBtn } from "@/components/ui/Button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Notice } from "@/components/ui/Notice";
import { useI18n } from "@/i18n";
import { ConfigEditor } from "@/views/ConfigEditor";
import { tr } from "../i18n/messages.ts";
import type { EditorLanguage } from "./ConfigCode";
import { EditorSkeleton } from "./EditorSkeleton";
import { useProfileDialog } from "./ProfileDialog";
import { DocumentFrame, EnhanceHint, type EnhanceStage } from "./ProfileDialogSkeleton";
export type EditorSpec = {
  title: string;
  initial: string;
  description?: string;
  save?: (text: string) => Promise<void>;
  language?: EditorLanguage;
  qr?: boolean;
  reset?: string;
  stage?: EnhanceStage;
};

async function formatDocument(text: string, language: EditorSpec["language"]) {
  if (language === "css") {
    const { format } = await import("prettier/standalone");
    return format(text, { parser: "css", plugins: [await import("prettier/plugins/postcss")] });
  }
  if (language === "js") {
    const { format } = await import("prettier/standalone");
    return format(text, {
      parser: "babel",
      plugins: await Promise.all([
        import("prettier/plugins/babel"),
        import("prettier/plugins/estree"),
      ]),
    });
  }
  // Format YAML cleanly via the shared `yaml` AST package to avoid shipping the heavy Prettier YAML parser chunk.
  const { parseDocument } = await import("yaml");
  const doc = parseDocument(text);
  if (doc.errors.length) {
    throw Error(tr("editor.yamlSyntaxError", { message: doc.errors[0]?.message ?? "" }));
  }
  return doc.toString({ indent: 2 });
}

export function ProfileEditor({
  spec,
  close,
  changed,
}: {
  spec: EditorSpec;
  close: () => void;
  changed?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [isDirty, setIsDirty] = useState(false);
  const [hasContent, setHasContent] = useState(
    () => spec.language === "css" || /\S/.test(spec.initial),
  );
  const instance = useRef<editor.IStandaloneCodeEditor | null>(null);
  const plainText = useRef<HTMLTextAreaElement | null>(null);
  const operation = useRef(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const { expanded, setExpanded, activity: pending, setActivity: setPending } = useProfileDialog();
  const readOnly = !spec.save;
  const busy = pending !== null;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const canSave = (draft: string) =>
    draft !== spec.initial && (spec.language === "css" || !!draft.trim());

  async function run(action: () => Promise<void>, kind: "edit" | "save" = "edit") {
    if (operation.current) return;
    operation.current = true;
    setPending(kind);
    setError(null);
    try {
      await action();
    } catch (problem) {
      if (mounted.current) setError(problem as Error);
    } finally {
      operation.current = false;
      if (mounted.current) setPending(null);
    }
  }

  async function editDocument(action: "paste" | "format") {
    const field = plainText.current;
    if (field && !readOnly) {
      const original = field.value;
      const start = action === "paste" ? field.selectionStart : 0;
      const end = action === "paste" ? field.selectionEnd : original.length;
      const replacement =
        action === "paste"
          ? await navigator.clipboard.readText()
          : await formatDocument(original, spec.language);
      if (!replacement || !field.isConnected || field.value !== original) return;
      field.setRangeText(replacement, start, end, "end");
      setIsDirty(field.value !== spec.initial);
      setHasContent(spec.language === "css" || /\S/.test(field.value));
      field.focus();
      return;
    }
    const view = instance.current;
    const model = view?.getModel();
    if (!view || !model || readOnly) return;
    const version = model.getVersionId();
    const ranges = action === "paste" ? view.getSelections() : [model.getFullModelRange()];
    if (!ranges?.length) return;
    const replacement =
      action === "paste"
        ? await navigator.clipboard.readText()
        : await formatDocument(model.getValue(), spec.language);
    if (!replacement || model.isDisposed() || model.getVersionId() !== version) return;
    view.pushUndoStop();
    view.executeEdits(
      action,
      ranges.map((range) => ({
        range,
        text: replacement,
        forceMoveMarkers: true,
      })),
    );
    view.pushUndoStop();
    view.focus();
  }

  if (spec.qr) {
    const qrTooLong = !spec.initial || new TextEncoder().encode(spec.initial).length > 2000;
    return (
      <>
        <DialogHeader>
          <DialogTitle>{spec.title}</DialogTitle>
          <DialogDescription className="sr-only">{t("editor.scanQr")}</DialogDescription>
        </DialogHeader>
        <div className="pb-2">
          {qrTooLong ? (
            <Notice tone="warning">{t("profileView.qrUnavailable")}</Notice>
          ) : (
            <div className="flex justify-center rounded-xl bg-qr-surface p-4 [&_svg]:h-auto [&_svg]:max-w-full">
              <QRCodeSVG value={spec.initial} size={256} level="M" title={spec.title} />
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <DocumentFrame
      title={spec.title}
      readOnly={readOnly}
      description={spec.description}
      actions={
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: editor action button group */}
          <div role="group" aria-label={t("editor.toolsAria")} className="document-tools">
            {!readOnly && (
              <>
                <IconBtn
                  bare
                  label={t("editor.paste")}
                  disabled={!ready || busy}
                  onClick={() => void run(() => editDocument("paste"))}
                >
                  <ClipboardPaste />
                </IconBtn>
                <IconBtn
                  bare
                  label={t("editor.format")}
                  disabled={!ready || busy}
                  onClick={() => void run(() => editDocument("format"))}
                >
                  <Paintbrush />
                </IconBtn>
              </>
            )}
            <IconBtn
              bare
              label={expanded ? t("editor.restoreSize") : t("editor.maximize")}
              aria-pressed={expanded}
              onMouseDown={(event) => {
                if (instance.current?.hasTextFocus()) event.preventDefault();
              }}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </IconBtn>
          </div>
          {spec.reset !== undefined &&
            (() => {
              const resetText = spec.reset;
              return (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !ready}
                  onClick={() => {
                    const field = plainText.current;
                    if (field) {
                      field.value = resetText;
                      setIsDirty(resetText !== spec.initial);
                      setHasContent(spec.language === "css" || /\S/.test(resetText));
                      return;
                    }
                    const view = instance.current;
                    const model = view?.getModel();
                    if (view && model && !model.isDisposed()) {
                      view.pushUndoStop();
                      view.executeEdits("reset", [
                        {
                          range: model.getFullModelRange(),
                          text: resetText,
                          forceMoveMarkers: true,
                        },
                      ]);
                      view.pushUndoStop();
                      setIsDirty(resetText !== spec.initial);
                      setHasContent(spec.language === "css" || /\S/.test(resetText));
                    }
                  }}
                >
                  <RotateCcw aria-hidden />
                  {t("editor.resetDefault")}
                </Button>
              );
            })()}
          <Button type="button" variant="secondary" disabled={busy} onClick={close}>
            {readOnly ? t("common.close") : t("common.cancel")}
          </Button>
          {!readOnly && (
            <Button
              type="button"
              disabled={busy || !ready || !isDirty || !hasContent}
              onClick={() =>
                void run(async () => {
                  const draft =
                    plainText.current?.value ?? instance.current?.getModel()?.getValue();
                  if (!spec.save || !ready || draft === undefined || !canSave(draft)) return;
                  if (spec.language === "yaml" || !spec.language) {
                    const trimmed = draft.trim();
                    const isShareLinks =
                      /^(?:ss|ssr|vmess|vless|trojan|hy|hysteria2?|tuic|socks5?|https?):\/\//i.test(
                        trimmed,
                      );
                    if (
                      !isShareLinks ||
                      spec.stage === "globalMerge" ||
                      spec.stage === "profileMerge"
                    ) {
                      const { isMap, parseDocument } = await import("yaml");
                      const parsed = parseDocument(draft);
                      if (parsed.errors.length) {
                        throw Error(
                          t("editor.yamlSyntaxError", { message: parsed.errors[0]?.message ?? "" }),
                        );
                      }
                      if (
                        (spec.stage === "globalMerge" || spec.stage === "profileMerge") &&
                        !isMap(parsed.contents)
                      )
                        throw Error(t("editor.overrideMustBeMap"));
                    }
                  }
                  await spec.save(draft);
                  await changed?.();
                  close();
                }, "save")
              }
            >
              {pending === "save" ? t("editor.saving") : t("editor.save")}
            </Button>
          )}
        </>
      }
    >
      {spec.stage && <EnhanceHint stage={spec.stage} />}
      <Issue error={error} />
      <div className="code-surface">
        <Suspense fallback={<EditorSkeleton label={t("editor.loading")} />}>
          <ConfigEditor
            title={spec.title}
            language={spec.language}
            defaultValue={spec.initial}
            readOnly={readOnly || pending === "save"}
            onChange={(next) => {
              setIsDirty(next !== spec.initial);
              setHasContent(spec.language === "css" || /\S/.test(next));
              setError((prev) => (prev ? null : prev));
            }}
            documentLayout
            onFallbackMount={(field) => {
              instance.current = null;
              plainText.current = field;
              setReady(true);
            }}
            onMount={(view) => {
              instance.current = view;
              setReady(true);
            }}
          />
        </Suspense>
      </div>
    </DocumentFrame>
  );
}
