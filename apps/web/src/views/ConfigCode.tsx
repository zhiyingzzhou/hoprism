import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/editor";
import { useEffect, useMemo, useState } from "react";
import "monaco-editor/languages/definitions/yaml/register";
import "monaco-editor/languages/definitions/javascript/register";
import "monaco-editor/languages/definitions/css/register";
import "monaco-editor/features/find/register";
import "monaco-editor/features/folding/register";
import "monaco-editor/features/bracketMatching/register";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import { useI18n } from "@/i18n";
import { subscribeThemeChange } from "@/lib/theme-events";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { useRootDarkMode } from "@/visual/globe-theme";
import { EditorSkeleton } from "./EditorSkeleton";

Object.assign(self, {
  MonacoEnvironment: { getWorker: () => new EditorWorker() },
});
loader.config({ monaco });

export type EditorLanguage = "yaml" | "js" | "css";

function resolveMonoFont(): string {
  if (typeof document === "undefined") return "monospace";
  return (
    getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace"
  );
}

export default function ConfigCode({
  title,
  language = "yaml",
  value,
  readOnly = false,
  onChange,
  onMount,
  documentLayout = false,
}: {
  title: string;
  language?: EditorLanguage;
  value: string;
  readOnly?: boolean;
  onChange: (next: string) => void;
  onMount?: (editor: monaco.editor.IStandaloneCodeEditor) => void;
  documentLayout?: boolean;
}) {
  const { t } = useI18n();
  const dark = useRootDarkMode();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [fontFamily, setFontFamily] = useState(resolveMonoFont);
  useEffect(() => {
    const root = document.documentElement;
    const update = () => {
      setFontFamily(resolveMonoFont());
      const context = document.createElement("canvas").getContext("2d", {
        willReadFrequently: true,
      });
      if (!context) return;
      const styles = getComputedStyle(root);
      function readColor(token: string) {
        if (!context) return "";
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = styles.getPropertyValue(token);
        context.fillRect(0, 0, 1, 1);
        return `#${Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3), (part) => part.toString(16).padStart(2, "0")).join("")}`;
      }
      const background = readColor("--card");
      monaco.editor.defineTheme("hoprism", {
        base: dark ? "vs-dark" : "vs",
        inherit: true,
        rules: [],
        colors: {
          "editor.background": background,
          "editorGutter.background": background,
          "editor.foreground": readColor("--card-foreground"),
          "editorLineNumber.foreground": readColor("--muted-foreground"),
          "editorCursor.foreground": readColor("--primary-text"),
        },
      });
      monaco.editor.setTheme("hoprism");
    };
    update();
    return subscribeThemeChange(update);
  }, [dark]);
  const wideDocument = useMediaQuery("(min-width: 1500px)");

  const options = useMemo<monaco.editor.IStandaloneEditorConstructionOptions>(
    () => ({
      ariaLabel: title,
      automaticLayout: true,
      readOnly,
      domReadOnly: readOnly,
      tabSize: 2,
      fontSize: 13,
      fontFamily,
      minimap: { enabled: false },
      scrollbar: {
        verticalScrollbarSize: 12,
        verticalSliderSize: 6,
        horizontalScrollbarSize: 12,
        horizontalSliderSize: 6,
        useShadows: false,
      },
      scrollBeyondLastLine: false,
      wordWrap: "on",
      editContext: false,
      accessibilitySupport: "on",
      fixedOverflowWidgets: true,
      ...(documentLayout && {
        minimap: { enabled: wideDocument },
        mouseWheelZoom: true,
        padding: { top: 27 },
        fontSize: 15,
        lineHeight: 23,
        lineNumbersMinChars: 5,
        fontLigatures: false,
        wordWrap: "off",
        smoothScrolling: !reducedMotion,
        readOnlyMessage: { value: t("editor.readOnlyMessage") },
      }),
    }),
    [title, readOnly, fontFamily, documentLayout, wideDocument, reducedMotion, t],
  );

  return (
    <Editor
      height="100%"
      width="100%"
      language={language === "js" ? "javascript" : language}
      value={value}
      theme="hoprism"
      loading={<EditorSkeleton label={t("editor.initializing")} />}
      onChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
      onMount={onMount}
      options={options}
    />
  );
}
