import { type Language, translate } from "../i18n/messages.ts";

export type FormControlElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isInputElement(control: FormControlElement): control is HTMLInputElement {
  if (typeof HTMLInputElement !== "undefined") return control instanceof HTMLInputElement;
  return control.tagName === "INPUT";
}

export function cleanFieldLabel(text: string | null | undefined): string {
  return (text ?? "").trim().replace(/[:：]\s*$/, "");
}

export function isControlEmpty(control: FormControlElement): boolean {
  if (!control.required) return false;
  if (isInputElement(control) && control.type === "password") {
    return control.value.length === 0;
  }
  return control.value.trim().length === 0;
}

export function describeControlValidity(
  control: FormControlElement,
  label?: string,
  locale: Language = "zh-CN",
): string {
  const { validity } = control;
  if (validity.customError && control.validationMessage) {
    return control.validationMessage;
  }
  const cleanLabel = cleanFieldLabel(label);
  if (validity.valueMissing || isControlEmpty(control)) {
    return cleanLabel
      ? translate(locale, "validation.requiredNamed", { label: cleanLabel })
      : translate(locale, "validation.required");
  }
  if (validity.typeMismatch) {
    if (isInputElement(control)) {
      if (control.type === "url") return translate(locale, "validation.invalidUrl");
      if (control.type === "email") return translate(locale, "validation.invalidEmail");
    }
    return translate(locale, "validation.invalidFormat");
  }
  if (validity.badInput) {
    return translate(locale, "validation.badNumber");
  }
  if (validity.rangeUnderflow || validity.rangeOverflow) {
    if (isInputElement(control)) {
      const { min, max } = control;
      if (min !== "" && max !== "") {
        return translate(locale, "validation.rangeBetween", { min, max });
      }
      if (min !== "") return translate(locale, "validation.rangeMin", { min });
      if (max !== "") return translate(locale, "validation.rangeMax", { max });
    }
    return translate(locale, "validation.rangeFallback");
  }
  if (validity.stepMismatch) {
    if (isInputElement(control) && control.step === "1") {
      return translate(locale, "validation.integerOnly");
    }
    return translate(locale, "validation.stepMismatch");
  }
  if (validity.tooShort && "minLength" in control && control.minLength > 0) {
    return translate(locale, "validation.tooShort", { minLength: control.minLength });
  }
  if (validity.tooLong && "maxLength" in control && control.maxLength > 0) {
    return translate(locale, "validation.tooLong", { maxLength: control.maxLength });
  }
  if (validity.patternMismatch) {
    return translate(locale, "validation.patternMismatch");
  }
  return control.validationMessage || translate(locale, "validation.fallback");
}

export function validateControl(
  control: FormControlElement,
  label?: string,
  locale: Language = "zh-CN",
): string | null {
  if (control.disabled) return null;
  if (isInputElement(control) && control.type === "hidden") return null;
  if (control.validity.valid && !isControlEmpty(control)) return null;
  return describeControlValidity(control, label, locale);
}

export function mergeDescribedBy(...ids: (string | undefined)[]): string | undefined {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const chunk of ids) {
    if (!chunk) continue;
    for (const token of chunk.split(/\s+/)) {
      if (token && !seen.has(token)) {
        seen.add(token);
        tokens.push(token);
      }
    }
  }
  return tokens.length ? tokens.join(" ") : undefined;
}
