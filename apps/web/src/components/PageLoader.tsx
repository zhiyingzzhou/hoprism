import { Component, type ReactNode, Suspense } from "react";
import { useI18n } from "@/i18n";
import { tr } from "@/i18n/messages";
import { RecoveryView } from "./RecoveryView";

function RootErrorFallback() {
  return (
    <RecoveryView
      standalone
      title={tr("ui.errorBoundary.rootTitle")}
      description={tr("ui.errorBoundary.rootDesc")}
      action={tr("ui.errorBoundary.reload")}
      onRetry={() => window.location.reload()}
    />
  );
}

function PageErrorFallback() {
  const { t } = useI18n();
  return (
    <RecoveryView
      title={t("ui.errorBoundary.pageTitle")}
      description={t("ui.errorBoundary.pageDesc")}
      action={t("ui.errorBoundary.reload")}
      onRetry={() => window.location.reload()}
    />
  );
}

export async function reportRenderError(error: Error) {
  console.error("Hoprism render failed", error);
  if (
    !navigator.onLine ||
    !/Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk .* failed/i.test(
      error.message,
    )
  )
    return;
  try {
    const key = "hoprism.chunkRetry";
    if (Date.now() - Number(sessionStorage.getItem(key)) < 60000) return;
    // Only an actual deployment change can repair an obsolete module URL.
    const page = location.href;
    const entry = (doc: Document) =>
      doc.querySelector('script[type="module"][src]')?.getAttribute("src");
    const current = entry(document);
    if (!current) return;
    const response = await fetch("/", {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    const next = entry(new DOMParser().parseFromString(await response.text(), "text/html"));
    if (!next || next === current || page !== location.href) return;
    if (Date.now() - Number(sessionStorage.getItem(key)) < 60000) return;
    sessionStorage.setItem(key, String(Date.now()));
    location.reload();
  } catch {
    /* RecoveryView still provides manual retry when storage is unavailable. */
  }
}

export class RootErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  componentDidCatch(error: Error) {
    void reportRenderError(error);
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <RootErrorFallback />;
    return this.props.children;
  }
}

export class PageLoader extends Component<{
  children: ReactNode;
  fallback?: ReactNode;
  errorFallback?: ReactNode;
}> {
  state = { failed: false };

  componentDidCatch(error: Error) {
    void reportRenderError(error);
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed)
      return this.props.errorFallback === undefined ? (
        <PageErrorFallback />
      ) : (
        this.props.errorFallback
      );
    if (this.props.fallback === undefined) return this.props.children;
    return <Suspense fallback={this.props.fallback}>{this.props.children}</Suspense>;
  }
}
