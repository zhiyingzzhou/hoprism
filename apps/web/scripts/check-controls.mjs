import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const source = fileURLToPath(new URL("../src", import.meta.url));
const primitives = new Map([
  ["components/ui/Input.tsx", "input"],
  ["components/ui/Choice.tsx", "input"],
  ["components/ui/ValidatedForm.tsx", "form"],
  ["components/ui/Textarea.tsx", "textarea"],
]);
const widgets = new Set(
  "button select option optgroup input textarea details summary progress dialog datalist meter form".split(
    " ",
  ),
);
const pickers = new Set("color range date datetime-local month week time".split(" "));
const rawPaletteClass =
  /\b(?:bg|text|border|ring|outline|fill|stroke|divide|shadow|from|via|to|accent)-(?:amber|emerald|red|blue|green|yellow|purple|pink|indigo|teal|cyan|orange|lime|rose|sky|violet|fuchsia|slate|gray|zinc|neutral|stone)(?:-\d+|\/\d+)\b/;
const rawMonochrome =
  /\b(?:bg|text|border|ring|outline|fill|stroke|divide|shadow|from|via|to|accent)-(?:white|black)\b/;
const unrestrictedAnimation = /(?<!motion-safe:)\banimate-(?:spin|pulse|ping|bounce)\b/;
const rawVarBracket = /\[(?:length:)?var\(--(?!radix-)[^[\]]+\)\]/;
const arbitraryZIndex = /\bz-(?:\[[^[\]]+\]|\d+\b)/;
const violations = [];

function checkStringLiteral(node, text, reject) {
  if (/\b(?:text|size|rounded|w|h|min-w|min-h|max-w|max-h)-\[\d+(?:\.\d+)?px\]/.test(text)) {
    reject(node, "use the shared type, icon, spacing and corner scales");
  }
  if (/\b(?:min-h|min-w|max-h|max-w|size|w|h)-(?:[5-9]|[1-9]\d+)\.5\b/.test(text)) {
    reject(node, "use standard Tailwind spacing scale instead of arbitrary fractional values");
  }
  if (/\bbreak-words\b/.test(text)) {
    reject(node, "use Tailwind's canonical wrap-anywhere utility instead of break-words");
  }
  if (/\[overflow-wrap:anywhere\]/.test(text)) {
    reject(node, "use Tailwind's canonical wrap-anywhere utility");
  }
  if (
    /(?:^|\s)border(?:-border)?(?:\/\d+)?(?:\s|$)/.test(text) &&
    /(?:^|\s)bg-surface(?:\/\d+)?(?:\s|$)/.test(text) &&
    /(?:^|\s)rounded-/.test(text)
  ) {
    reject(node, "use InsetList or surface-inset for inset content");
  }
  if (/\b(?:min|max)-\[\d+px\]:/.test(text)) {
    reject(
      node,
      "use canonical Tailwind breakpoints (sm, md, lg, xl) instead of arbitrary px media queries",
    );
  }
  if (/\bborder-\[\d+(?:\.\d+)?px\]/.test(text)) {
    reject(node, "use standard border width utilities instead of arbitrary pixel widths");
  }
  if (rawPaletteClass.test(text)) {
    reject(node, "use semantic theme color tokens instead of raw palette classes");
  }
  if (rawMonochrome.test(text)) {
    reject(node, "use a semantic foreground, background or contrast token");
  }
  if (rawVarBracket.test(text)) {
    reject(node, "use CSS variables directly or Tailwind theme utilities instead of [var(--...)]");
  }
  if (unrestrictedAnimation.test(text)) reject(node, "use motion-safe: for continuous animations");
  if (arbitraryZIndex.test(text)) {
    reject(node, "use --z-* tokens");
  }
}

function check(file) {
  const document = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  function reject(node, message) {
    const { line } = document.getLineAndCharacterOfPosition(node.getStart());
    violations.push(`${relative(source, file)}:${line + 1}: ${message}`);
  }
  function inspect(node) {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      checkStringLiteral(node, node.text, reject);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText();
      const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
      const attr = (key) => attributes.find((attribute) => attribute.name.getText() === key);
      const raw = attr("type")?.initializer;
      const type = (raw && ts.isJsxExpression(raw) ? raw.expression : raw)?.text;
      const hiddenFile =
        name === "input" && type === "file" && attr("hidden") && !attr("hidden").initializer;
      if (primitives.get(relative(source, file)) !== name && widgets.has(name) && !hiddenFile)
        reject(node, `use a component instead of <${name}>`);
      if (pickers.has(type) || (attr("native") && /Select/.test(name)))
        reject(node, "use a themed picker");
      if (
        attr("title") &&
        (/^[a-z]/.test(name) || /(?:Button|IconBtn|Trigger|Input|Checkbox|Switch)$/.test(name))
      )
        reject(node, "use a tooltip component");
      if (name === "IconBtn" && !attr("label") && !attr("aria-label") && !attr("aria-labelledby"))
        reject(node, "name icon actions independently of their tooltip");
    } else if (
      ts.isPropertyAssignment(node) &&
      node.name.getText().replaceAll(/["']/g, "") === "borderRadius" &&
      ts.isNumericLiteral(node.initializer)
    ) {
      reject(node, "use rounded-* corner tokens instead of numeric borderRadius");
    } else if (
      ts.isPropertyAssignment(node) &&
      node.name.getText().replaceAll(/["']/g, "") === "zIndex" &&
      !node.initializer.getText().includes("var(--z-")
    ) {
      reject(node, "use --z-* tokens for stacking");
    } else if (ts.isCallExpression(node)) {
      const call = node.expression.getText();
      if (
        /^(?:(?:window|globalThis|self)\.)?(?:alert|confirm|prompt)$/.test(call) ||
        call.endsWith(".reportValidity")
      )
        reject(node, "use an in-panel dialog or validation message");
    }
    ts.forEachChild(node, inspect);
  }
  inspect(document);
}
for (const file of readdirSync(source, { recursive: true }))
  if (/\.tsx?$/.test(file)) check(join(source, file));
  else if (file.endsWith(".css")) {
    for (const [index, line] of readFileSync(join(source, file), "utf8").split("\n").entries()) {
      const tokenFile = /^styles\/(?:tokens\.css|themes\/)/.test(file);
      if (
        !tokenFile &&
        /#[a-f\d]{3,8}\b|\brgba?\(\s*\d|\boklch\(|border-radius:\s*(?:\d+px|50%)\s*;|font-family:\s*(?!\s*(?:inherit|var\())\S|!important/i.test(
          line,
        )
      )
        violations.push(`${file}:${index + 1}: use shared CSS tokens and cascade layers`);
      if (/@layer\s+utilities\b/.test(line))
        violations.push(`${file}:${index + 1}: avoid @layer utilities overrides in app CSS`);
      if (/\bz-index:\s*-?\d/.test(line))
        violations.push(`${file}:${index + 1}: use a --z-* token`);
      if (/@media\s*\([^)]*max-width:\s*768px\b/.test(line))
        violations.push(`${file}:${index + 1}: use 767.98px instead of 768px for max-width`);
    }
  }
if (violations.length) {
  console.error(violations.join("\n"));
  process.exitCode = 1;
} else console.log("No native page widgets or browser dialogs.");
