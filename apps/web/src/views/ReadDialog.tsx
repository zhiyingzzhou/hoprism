import { type ReactNode, startTransition, useEffect, useReducer, useState } from "react";
import { PageLoader } from "@/components/PageLoader";
import { tr } from "../i18n/messages.ts";

export type DialogRequest = {
  title: string;
  preview: (state: DialogPreviewState) => ReactNode;
} & ({ load: (signal: AbortSignal) => Promise<ReactNode> } | { content: ReactNode });

export type DialogPreviewState = {
  title: string;
  close: () => void;
  error?: Error | null;
  retry?: () => void;
};

type ReadResult = { request: DialogRequest; attempt: number } & (
  | { content: ReactNode }
  | { error: Error }
);

export function ReadDialog({ request, close }: { request: DialogRequest; close: () => void }) {
  const [attempt, retry] = useReducer((previous: number) => previous + 1, 0);
  const [result, setResult] = useState<ReadResult | null>(null);
  useEffect(() => {
    if (!("load" in request)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    void request.load(signal).then(
      (content) => {
        if (!controller.signal.aborted)
          startTransition(() => setResult({ request, attempt, content }));
      },
      (problem: Error) => {
        if (!controller.signal.aborted)
          setResult({
            request,
            attempt,
            error: signal.aborted ? Error(tr("editor.readTimeout")) : problem,
          });
      },
    );
    return () => controller.abort();
  }, [request, attempt]);
  const current = result?.request === request && result.attempt === attempt ? result : null;
  const error = current && "error" in current ? current.error : null;
  const content =
    "content" in request
      ? request.content
      : current && "content" in current
        ? current.content
        : null;
  const placeholder = request.preview({ title: request.title, close, error, retry });
  return <PageLoader fallback={placeholder}>{content ?? placeholder}</PageLoader>;
}
