import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useI18n } from "@/i18n";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/AlertDialog";
import { captureFocusedOpener } from "./ui/Dialog";

type Prompt = {
  message: string;
  title: string;
  confirmLabel: string;
  cancelLabel: string;
  tone?: "default" | "destructive";
};
type PromptInput =
  | string
  | {
      message: string;
      title?: string;
      confirmLabel?: string;
      cancelLabel?: string;
      tone?: "default" | "destructive";
    };
type Ask = (prompt: PromptInput, signal: AbortSignal) => Promise<boolean>;
const Context = createContext<Ask | null>(null);

export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const pending = useRef<((answer: boolean) => void) | null>(null);
  const [request, show] = useState<{
    prompt: Prompt;
    trigger: HTMLElement | null;
  } | null>(null);
  const ask = useCallback<Ask>(
    (prompt, signal) => {
      if (signal.aborted || pending.current) return Promise.resolve(false);
      const trigger = captureFocusedOpener();
      return new Promise((resolve) => {
        const cancel = () => pending.current?.(false);
        pending.current = (answer) => {
          pending.current = null;
          signal.removeEventListener("abort", cancel);
          show(null);
          resolve(answer);
        };
        signal.addEventListener("abort", cancel, { once: true });
        show({
          trigger,
          prompt:
            typeof prompt === "string"
              ? {
                  message: prompt,
                  title: t("ui.confirm.title"),
                  confirmLabel: t("ui.confirm.confirm"),
                  cancelLabel: t("common.cancel"),
                }
              : {
                  message: prompt.message,
                  title: prompt.title ?? t("ui.confirm.title"),
                  confirmLabel: prompt.confirmLabel ?? t("ui.confirm.confirm"),
                  cancelLabel: prompt.cancelLabel ?? t("common.cancel"),
                  tone: prompt.tone,
                },
        });
      });
    },
    [t],
  );
  useEffect(() => () => pending.current?.(false), []);
  return (
    <Context.Provider value={ask}>
      {children}
      {request && (
        <AlertDialog open onOpenChange={(open) => !open && pending.current?.(false)}>
          <AlertDialogContent
            onEscapeKeyDown={(event) => event.stopPropagation()}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const target = request.trigger;
              if (target?.isConnected) {
                target.focus({ preventScroll: true });
                queueMicrotask(() => {
                  if (
                    target.isConnected &&
                    (!document.activeElement ||
                      document.activeElement === document.body ||
                      document.activeElement === document.documentElement)
                  ) {
                    target.focus({ preventScroll: true });
                  }
                });
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>{request.prompt.title}</AlertDialogTitle>
              <AlertDialogDescription>{request.prompt.message}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{request.prompt.cancelLabel}</AlertDialogCancel>
              <AlertDialogAction
                variant={request.prompt.tone === "destructive" ? "destructive" : "default"}
                onClick={() => pending.current?.(true)}
              >
                {request.prompt.confirmLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </Context.Provider>
  );
}

export function useConfirmation() {
  const ask = useContext(Context);
  if (!ask) throw new Error("ConfirmationProvider is required");
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    lifetime.current = new AbortController();
    return () => lifetime.current?.abort();
  }, []);
  return useCallback(
    (prompt: PromptInput, signal?: AbortSignal) => {
      if (!lifetime.current) return Promise.resolve(false);
      return ask(
        prompt,
        signal ? AbortSignal.any([signal, lifetime.current.signal]) : lifetime.current.signal,
      );
    },
    [ask],
  );
}
