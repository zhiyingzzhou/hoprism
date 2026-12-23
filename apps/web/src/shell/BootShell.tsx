import { WorkspaceBoot } from "../components/WorkspaceBoot.tsx";
import type { BootSurface } from "./boot-surface.ts";
import {
  FirstConnectGateBoot,
  LoginGateSkeleton,
  PendingGateBoot,
  SetupGateSkeleton,
} from "./GateSkeletons.tsx";

/**
 * Unified boot-surface dispatcher shared by static HTML pre-rendering and runtime gateway loading.
 */
export function BootShell({
  surface,
  collapsed = false,
  initial = false,
}: {
  surface: BootSurface;
  collapsed?: boolean;
  initial?: boolean;
}) {
  switch (surface) {
    case "workspace":
      return <WorkspaceBoot collapsed={collapsed} initial={initial} />;
    case "first-connect":
      return <FirstConnectGateBoot initial={initial} />;
    case "auth-setup":
      return <SetupGateSkeleton initial={initial} />;
    case "auth-local":
      return <LoginGateSkeleton initial={initial} />;
    default:
      return <PendingGateBoot initial={initial} />;
  }
}
