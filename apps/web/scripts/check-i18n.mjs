import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { dictionaries } from "../src/i18n/messages.ts";

const source = fileURLToPath(new URL("../src", import.meta.url));
const i18nDir = join(source, "i18n");
const cjkPattern = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

const violations = [];
const usedKeys = new Set();
const prefixes = new Set();

// 1. Verify zh-CN and en-US dictionaries have identical keys, non-empty text, and matching placeholders.
const zh = dictionaries["zh-CN"];
const en = dictionaries["en-US"];
const zhKeys = Object.keys(zh).sort();
const enKeys = Object.keys(en).sort();
const zhSet = new Set(zhKeys);
const enSet = new Set(enKeys);

for (const key of zhKeys) {
  if (!enSet.has(key)) {
    violations.push(`i18n/en-US.ts: missing translation key "${key}"`);
  }
}
for (const key of enKeys) {
  if (!zhSet.has(key)) {
    violations.push(`i18n/zh-CN.ts: missing translation key "${key}"`);
  }
}

const placeholders = (text) =>
  [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort();

for (const key of zhKeys) {
  if (!enSet.has(key)) continue;
  const zhVal = zh[key];
  const enVal = en[key];
  if (!zhVal.trim()) violations.push(`i18n/zh-CN.ts: empty translation for "${key}"`);
  if (!enVal.trim()) violations.push(`i18n/en-US.ts: empty translation for "${key}"`);
  const zhVars = placeholders(zhVal).join(",");
  const enVars = placeholders(enVal).join(",");
  if (zhVars !== enVars) {
    violations.push(`i18n: placeholder mismatch for "${key}" (zh=[${zhVars}] vs en=[${enVars}])`);
  }
  if (/[。！？.!?]$/.test(zhVal.trimEnd()) !== /[.!?]$/.test(enVal.trimEnd()))
    violations.push(`i18n: inconsistent sentence endings for "${key}"`);
  if (/[？?]$/.test(zhVal.trimEnd()) !== /\?$/.test(enVal.trimEnd()))
    violations.push(`i18n: inconsistent question ending for "${key}"`);
}

// 2. Reject hardcoded CJK characters in UI strings outside src/i18n/.
function scanFile(file) {
  const sourceText = readFileSync(file, "utf8");
  const lines = sourceText.split("\n");
  const document = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  function reject(node, text) {
    const { line } = document.getLineAndCharacterOfPosition(node.getStart());
    const preview = text.trim().replace(/\s+/g, " ").slice(0, 60);
    violations.push(`${relative(source, file)}:${line + 1}: hardcoded CJK UI text "${preview}"`);
  }
  function isWireIdCommented(node) {
    const { line } = document.getLineAndCharacterOfPosition(node.getStart());
    return (lines[line] ?? "").includes("// i18n-wire-id:");
  }
  function checkCall(call) {
    const [key, vars] = call.arguments;
    if (!key) return;
    if (call.expression.getText() === "tr") {
      let scope = call.parent;
      // Array callbacks evaluated during module initialization also capture the initial language.
      while (scope && !ts.isSourceFile(scope)) {
        if (ts.isFunctionLike(scope) && !ts.isCallExpression(scope.parent)) break;
        scope = scope.parent;
      }
      if (ts.isSourceFile(scope))
        violations.push(
          `${relative(source, file)}: translation evaluated at module initialization: ${call.getText()}`,
        );
    }
    if (!ts.isStringLiteralLike(key) || !zhSet.has(key.text)) return;
    if (
      vars &&
      (!ts.isObjectLiteralExpression(vars) ||
        vars.properties.some((property) => ts.isSpreadAssignment(property)))
    )
      return;
    const supplied = (vars?.properties ?? [])
      .map((property) => property.name?.text)
      .sort()
      .join(",");
    const required = [...new Set(placeholders(zh[key.text]))].sort().join(",");
    if (supplied !== required)
      violations.push(
        `${relative(source, file)}: ${key.text} expects [${required}], received [${supplied}]`,
      );
  }
  function isKeyReference(node) {
    let parent = node.parent;
    while (parent && !ts.isSourceFile(parent)) {
      if (ts.isCallExpression(parent))
        return /^(?:[\w.]+\.)?(?:t|tr|translate|translateFn|hasTranslation|rule)$/.test(
          parent.expression.getText(),
        );
      if (ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent))
        return (
          parent.type.getText().includes("TranslationKey") || parent.type.getText() === "const"
        );
      if (ts.isPropertyAssignment(parent) && /key$/i.test(parent.name.getText())) return true;
      if (ts.isVariableDeclaration(parent))
        return (
          (ts.isIdentifier(parent.name) &&
            parent.name.text === "key" &&
            ts.isTemplateExpression(parent.initializer)) ||
          parent.type?.getText().includes("TranslationKey") ||
          ts.isArrayLiteralExpression(parent.initializer) ||
          ts.isObjectLiteralExpression(parent.initializer)
        );
      if (ts.isJsxAttribute(parent)) return /key$/i.test(parent.name.getText());
      parent = parent.parent;
    }
    return false;
  }
  function inspect(node) {
    if (
      ts.isCallExpression(node) &&
      /^(?:[\w.]+\.)?(?:t|tr|translateFn)$/.test(node.expression.getText())
    )
      checkCall(node);
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      cjkPattern.test(node.name.text)
    ) {
      reject(node.name, node.name.text);
    }
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      if (zhSet.has(node.text) && isKeyReference(node)) usedKeys.add(node.text);
      if (
        ts.isTemplateHead(node) &&
        /^[a-zA-Z][\w-]*(?:\.[\w-]+)*\.$/.test(node.text) &&
        isKeyReference(node)
      )
        prefixes.add(node.text);
      const attr = ts.isJsxExpression(node.parent) ? node.parent.parent : node.parent;
      const literal =
        ts.isJsxText(node) ||
        (ts.isJsxAttribute(attr) &&
          /^(aria-label|placeholder|title|subtitle|label|alt|description|okBtn|cancelBtn|confirmLabel|closeLabel|data-tooltip-content)$/.test(
            attr.name.getText(),
          )) ||
        (ts.isJsxExpression(node.parent) && ts.isJsxElement(attr));
      const technical =
        /^(?:Hoprism(?: \(Mihomo\))?|Mihomo Smart|Smart|IP|PAC|SHA-256:|FindProxyForURL\(url, host\)|%[\w-]+%|url|host|proxy|sniffer\.enable: true|sniffer\.sniff|docker-compose\.mihomo\.yml|\/hoprism-settings\.json)$/.test(
          node.text.trim(),
        );
      const example =
        ts.isJsxAttribute(attr) &&
        attr.name.getText() === "placeholder" &&
        /^(?:https?:\/\/|(?:proxy\.)?example\.(?:com|net)|mixed-port: )/.test(node.text);
      if (
        literal &&
        !technical &&
        !example &&
        /[a-zA-Z]{2,}/.test(node.text) &&
        !isWireIdCommented(node)
      ) {
        const { line } = document.getLineAndCharacterOfPosition(node.getStart());
        violations.push(
          `${relative(source, file)}:${line + 1}: English literal: ${node.text.trim().slice(0, 60)}`,
        );
      }
      if (cjkPattern.test(node.text) && !(ts.isStringLiteral(node) && isWireIdCommented(node))) {
        reject(node, node.text);
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(document);
}

for (const entry of readdirSync(source, { recursive: true })) {
  const full = join(source, entry);
  if (full.startsWith(`${i18nDir}/`) || full === i18nDir) continue;
  if (/\.tsx?$/.test(entry)) scanFile(full);
}

for (const key of zhKeys) {
  if (!usedKeys.has(key) && ![...prefixes].some((prefix) => key.startsWith(prefix)))
    violations.push(`Unused translation: ${key}`);
}
if (violations.length) {
  console.error(violations.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`i18n parity & source scan passed (${zhKeys.length} keys, 0 hardcoded CJK strings).`);
}
