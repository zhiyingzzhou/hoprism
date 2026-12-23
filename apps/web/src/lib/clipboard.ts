import { tr } from "../i18n/messages.ts";

export async function copyText(text: string) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      throw new Error(tr("app.clipboard.writeDenied"));
    }
  }
  if (window.isSecureContext) throw new Error(tr("app.clipboard.unavailable"));

  const focused = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.style.cssText = "position:fixed;top:0;left:-10000px";
  let copied = false;
  const provideText = (event: ClipboardEvent) => {
    if (!event.isTrusted || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    copied = true;
  };
  (focused?.closest('[role="dialog"], dialog') ?? document.body).append(field);
  document.addEventListener("copy", provideText, true);
  try {
    field.focus({ preventScroll: true });
    field.select();
    copied = document.execCommand("copy") && copied;
  } catch {
    copied = false;
  } finally {
    document.removeEventListener("copy", provideText, true);
    const shouldRestore = document.activeElement === field;
    field.remove();
    if (shouldRestore && focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
  if (!copied) throw new Error(tr("app.clipboard.writeDenied"));
}
