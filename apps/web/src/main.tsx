import { prefetchBootstrap } from "./shell/boot-prefetch";

prefetchBootstrap();

import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { qc } from "@/lib/api";
import { registerWorker } from "@/lib/service-worker";
import Console from "./Console";

import { RootErrorBoundary } from "./components/PageLoader";
import { PanelTooltip } from "./components/panel/PanelTooltip";
import { TooltipProvider } from "./components/ui/Tooltip";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root mount element");

createRoot(root).render(
  <QueryClientProvider client={qc}>
    <BrowserRouter>
      <TooltipProvider delayDuration={300}>
        <RootErrorBoundary>
          <Console />
        </RootErrorBoundary>
      </TooltipProvider>
      <PanelTooltip id="panel-hint" />
    </BrowserRouter>
  </QueryClientProvider>,
);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  if (document.readyState === "complete") registerWorker();
  else window.addEventListener("load", registerWorker, { once: true });
}
