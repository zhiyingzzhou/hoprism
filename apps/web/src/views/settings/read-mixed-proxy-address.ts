import { api, type Backend, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import { copyText } from "@/lib/clipboard";
import { core } from "@/lib/queries/core";
import { mixedProxyAddress, type ProxyShell, proxyEnv } from "./proxy-access";

export async function readProxyListeners(backend: Backend, signal: AbortSignal) {
  const [config, binding] = await Promise.all([
    core<Record<string, unknown>>(backend, "config", {}, signal),
    value(api.GET("/backends/{backend}", { ...sourceRequest(backend), signal })),
  ]);
  signal.throwIfAborted();
  return [config, binding, window.location.hostname] as const;
}

// Preserves Safari/WebKit user activation by passing a Promise<Blob> to ClipboardItem
// before awaiting the controller config fetch.
export async function copyProxyEnvironment(
  backend: Backend,
  shell: ProxyShell,
  signal: AbortSignal,
  messages: { unavailable: string; denied: string },
) {
  const clipboard = navigator.clipboard;
  if (!clipboard && window.isSecureContext) {
    throw new Error(messages.unavailable);
  }
  const text = readProxyListeners(backend, signal).then((args) =>
    proxyEnv(shell, mixedProxyAddress(...args)),
  );
  if (clipboard?.write && typeof ClipboardItem !== "undefined") {
    const data = text.then((command) => new Blob([command], { type: "text/plain" }));
    const written = (async () => clipboard.write([new ClipboardItem({ "text/plain": data })]))();
    const [source, write] = await Promise.allSettled([data, written]);
    if (source.status === "rejected") throw source.reason;
    if (write.status === "rejected") throw new Error(messages.denied);
    return;
  }
  const command = await text;
  signal.throwIfAborted();
  await copyText(command);
}
