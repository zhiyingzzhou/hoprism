import {
  type ComponentProps,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Issue } from "@/components/panel/Empty";
import { Notice } from "@/components/ui/Notice";
import { useI18n } from "@/i18n";
import { ApiError } from "@/lib/api";
import {
  cleanFieldLabel,
  type FormControlElement,
  FormValidationContext,
  useFormValidation,
  validateControl,
} from "@/lib/form-validation";
import { cn } from "@/lib/utils";

function resolveFieldId(control: HTMLElement): string | null {
  return (
    control.dataset.fieldId ||
    control.closest<HTMLElement>("[data-field-id]")?.dataset.fieldId ||
    null
  );
}

function resolveControlLabel(control: FormControlElement): string {
  const fieldLabel = control.closest<HTMLElement>("[data-field-label]")?.dataset.fieldLabel;
  if (fieldLabel) return cleanFieldLabel(fieldLabel);
  const ariaLabel = control.getAttribute("aria-label");
  if (ariaLabel) return cleanFieldLabel(ariaLabel);
  const domLabel = "labels" in control ? control.labels?.[0]?.textContent : undefined;
  return cleanFieldLabel(domLabel);
}

function isFormControl(target: EventTarget | null): target is FormControlElement {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function findFieldByName(form: HTMLFormElement, name: string): HTMLElement | null {
  const escaped = CSS.escape(name);
  return (
    form.querySelector<HTMLElement>(`[data-slot="field"][data-field-name="${escaped}"]`) ??
    form.querySelector<HTMLElement>(`[data-slot="field"]:has([name="${escaped}"])`)
  );
}

function focusFieldControl(fieldEl: HTMLElement) {
  fieldEl
    .querySelector<HTMLElement>(
      'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), [role="combobox"]:not([aria-disabled="true"]):not(:disabled), button[data-field-id]:not(:disabled)',
    )
    ?.focus();
}

export function FormIssue({ error }: { error?: Error | null }) {
  const validation = useFormValidation();
  return <Issue error={validation?.formError ?? error ?? null} />;
}

export function ValidatedForm({
  children,
  onSubmit,
  onInput,
  onChange,
  onBlurCapture,
  onReset,
  className,
  ref,
  validateRef,
  serverError,
  classifyServerError,
  ...props
}: ComponentProps<"form"> & {
  validateRef?: RefObject<(() => boolean) | null>;
  serverError?: Error | null;
  classifyServerError?: (error: ApiError) => string | null;
}) {
  const { language, t } = useI18n();
  const formNode = useRef<HTMLFormElement | null>(null);
  const submittedRef = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fallbackIssues, setFallbackIssues] = useState<string[]>([]);
  const [formError, setFormError] = useState<Error | null>(null);
  const serverFieldRef = useRef<{ fieldId: string; message: string } | null>(null);
  const classifyRef = useRef(classifyServerError);
  classifyRef.current = classifyServerError;

  const clearTrackedServerField = useCallback(() => {
    const tracked = serverFieldRef.current;
    if (!tracked) return;
    serverFieldRef.current = null;
    setErrors((current) => {
      if (current[tracked.fieldId] !== tracked.message) return current;
      const { [tracked.fieldId]: _cleared, ...rest } = current;
      return rest;
    });
  }, []);

  useEffect(() => {
    if (!serverError) {
      setFormError(null);
      clearTrackedServerField();
      return;
    }

    const candidate =
      serverError instanceof ApiError
        ? serverError.field || classifyRef.current?.(serverError) || null
        : null;
    const form = formNode.current;
    const fieldEl = candidate && form ? findFieldByName(form, candidate) : null;
    const targetFieldId = fieldEl?.dataset.fieldId;

    if (fieldEl && targetFieldId) {
      serverFieldRef.current = { fieldId: targetFieldId, message: serverError.message };
      setErrors({ [targetFieldId]: serverError.message });
      setFormError(null);
      queueMicrotask(() => focusFieldControl(fieldEl));
    } else {
      clearTrackedServerField();
      setFormError(serverError);
    }
  }, [serverError, clearTrackedServerField]);

  const setMergedRef = useCallback(
    (node: HTMLFormElement | null) => {
      formNode.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  const validate = useCallback(() => {
    const form = formNode.current;
    if (!form) return true;
    submittedRef.current = true;
    serverFieldRef.current = null;
    setFormError(null);
    const nextErrors: Record<string, string> = {};
    const nextFallback: string[] = [];
    let firstInvalid: FormControlElement | null = null;

    for (const control of form.querySelectorAll<FormControlElement>("input, textarea, select")) {
      const label = resolveControlLabel(control);
      const message = validateControl(control, label, language);
      const fieldId = resolveFieldId(control);
      if (message) {
        if (!firstInvalid) firstInvalid = control;
        if (fieldId) {
          if (!nextErrors[fieldId]) nextErrors[fieldId] = message;
        } else {
          control.setAttribute("aria-invalid", "true");
          const sep = t("common.fieldSeparator");
          nextFallback.push(
            label && !message.includes(label) ? `${label}${sep}${message}` : message,
          );
        }
      } else if (!fieldId && control.getAttribute("aria-invalid") === "true") {
        control.removeAttribute("aria-invalid");
      }
    }

    setErrors(nextErrors);
    setFallbackIssues(nextFallback);
    if (firstInvalid) {
      firstInvalid.focus();
      return false;
    }
    return true;
  }, [language, t]);

  useEffect(() => {
    if (!validateRef) return;
    validateRef.current = validate;
    return () => {
      validateRef.current = null;
    };
  }, [validateRef, validate]);

  const clearFieldError = useCallback((fieldId: string) => {
    if (serverFieldRef.current?.fieldId === fieldId) {
      serverFieldRef.current = null;
    }
    setErrors((current) => {
      if (!(fieldId in current)) return current;
      const { [fieldId]: _cleared, ...rest } = current;
      return rest;
    });
  }, []);

  const revalidateControl = useCallback(
    (control: FormControlElement, onlyIfErrored: boolean) => {
      const fieldId = resolveFieldId(control);
      const hasFallback = fallbackIssues.length > 0;
      if (onlyIfErrored) {
        if (fieldId && !(fieldId in errors)) return;
        if (!fieldId && !hasFallback && control.getAttribute("aria-invalid") !== "true") return;
      }
      if (fieldId && serverFieldRef.current?.fieldId === fieldId) {
        serverFieldRef.current = null;
      }
      const message = validateControl(control, resolveControlLabel(control), language);
      if (fieldId) {
        setErrors((current) => {
          if (!message) {
            if (!(fieldId in current)) return current;
            const { [fieldId]: _cleared, ...rest } = current;
            return rest;
          }
          if (current[fieldId] === message) return current;
          return { ...current, [fieldId]: message };
        });
      } else {
        if (message) {
          control.setAttribute("aria-invalid", "true");
        } else {
          control.removeAttribute("aria-invalid");
        }
        if (hasFallback) {
          const form = formNode.current;
          if (form) {
            const remaining: string[] = [];
            for (const item of form.querySelectorAll<FormControlElement>(
              "input, textarea, select",
            )) {
              if (resolveFieldId(item)) continue;
              const label = resolveControlLabel(item);
              const msg = validateControl(item, label, language);
              const sep = t("common.fieldSeparator");
              if (msg) remaining.push(label && !msg.includes(label) ? `${label}${sep}${msg}` : msg);
            }
            setFallbackIssues(remaining);
          }
        }
      }
    },
    [errors, fallbackIssues.length, language, t],
  );

  const contextValue = useMemo(
    () => ({ errors, formError, validate, clearFieldError }),
    [errors, formError, validate, clearFieldError],
  );

  return (
    <FormValidationContext.Provider value={contextValue}>
      <form
        {...props}
        ref={setMergedRef}
        className={cn("grid min-w-0 gap-(--form-gap)", className)}
        noValidate
        onInput={(event) => {
          if (isFormControl(event.target)) {
            revalidateControl(event.target, true);
          }
          onInput?.(event);
        }}
        onChange={(event) => {
          if (isFormControl(event.target)) {
            revalidateControl(event.target, true);
          }
          onChange?.(event);
        }}
        onBlurCapture={(event) => {
          if (
            isFormControl(event.target) &&
            (submittedRef.current || event.target.value.trim() !== "")
          ) {
            revalidateControl(event.target, false);
          }
          onBlurCapture?.(event);
        }}
        onReset={(event) => {
          submittedRef.current = false;
          serverFieldRef.current = null;
          setFormError(null);
          setErrors({});
          setFallbackIssues([]);
          onReset?.(event);
        }}
        onSubmit={(event) => {
          if (!validate()) {
            event.preventDefault();
            return;
          }
          onSubmit?.(event);
        }}
      >
        {children}
        {fallbackIssues.length > 0 && (
          <Notice tone="error" role="alert">
            {fallbackIssues.join(t("common.issueSeparator"))}
          </Notice>
        )}
      </form>
    </FormValidationContext.Provider>
  );
}
