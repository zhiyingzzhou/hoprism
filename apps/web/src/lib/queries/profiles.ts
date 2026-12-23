import { useQuery } from "@tanstack/react-query";
import { tr } from "../../i18n/messages.ts";
import { api, type Backend, type Models, qc, value } from "../api";
import { revisionRequest, sourceQueryKey, sourceRequest } from "../backend-sources";
import { useApp } from "./context";

export type Profile = Models["Profile"];
export type Hop = Models["Hop"];
export type Input = Models["ProfileInput"];

export function useProfiles(refetchInterval: number | false = false, enabled = true) {
  const { backend } = useApp();
  return useQuery({
    queryKey: sourceQueryKey("profiles", backend),
    enabled,
    refetchInterval,
    queryFn: ({ signal }) =>
      value(api.GET("/backends/{backend}/profiles", { ...sourceRequest(backend), signal })),
  });
}

export function readPublicationState(backend: Backend, signal?: AbortSignal) {
  return value(api.GET("/backends/{backend}/state", { ...sourceRequest(backend), signal }));
}

export function useStateInfo() {
  const { backend } = useApp();
  return useQuery({
    queryKey: sourceQueryKey("state", backend),
    queryFn: ({ signal }) => readPublicationState(backend, signal),
  });
}

export function activateProfile(
  backend: Backend,
  live: Models["State"] | undefined,
  profile: string,
  keepChain: boolean,
  signal?: AbortSignal,
) {
  if (!backend.managed) throw Error(tr("console.unsupportedPublish"));
  if (!live?.version) throw Error(tr("app.profiles.readStateFirst"));
  const preserveChain = keepChain && profile === live.profile;
  return value(
    api.PUT("/backends/{backend}/state", {
      signal,
      ...sourceRequest(backend),
      body: {
        expectedVersion: live.version,
        profile,
        group: preserveChain ? live.group : "",
        hops: preserveChain ? live.hops : [],
      },
    }),
  );
}

export function previewProfileActivation(
  backend: Backend,
  live: Models["State"] | undefined,
  profile: string,
  keepChain: boolean,
  signal?: AbortSignal,
  omitFullYaml = false,
) {
  if (!backend.managed) throw Error(tr("console.unsupportedPublish"));
  if (!live?.version) throw Error(tr("app.profiles.readStateFirst"));
  const preserveChain = keepChain && profile === live.profile;
  const req = sourceRequest(backend);
  return value(
    api.POST("/backends/{backend}/state/preview", {
      ...(omitFullYaml ? { params: { ...req.params, query: { omitFullYaml: true } } } : req),
      body: {
        expectedVersion: live.version,
        profile,
        group: preserveChain ? live.group : "",
        hops: preserveChain ? live.hops : [],
      },
      signal,
    }),
  );
}

export function saveBaseline(backend: Backend, version: string, content: string) {
  return value(
    api.PUT("/backends/{backend}/baseline", {
      ...revisionRequest(backend, version),
      body: { content },
    }),
  );
}

export function restorePublishedProfile(backend: Backend, live: Models["State"] | undefined) {
  if (!backend.managed) throw Error(tr("console.unsupportedPublish"));
  if (!live?.version) throw Error(tr("app.profiles.readStateFirst"));
  if (!live.revertedToBaseline) throw Error(tr("app.profiles.notAtBaseline"));
  return value(
    api.POST("/backends/{backend}/state/restore", {
      ...revisionRequest(backend, live.version),
    }),
  );
}

export function publicationWarning(status?: string) {
  if (status === "drifted") return tr("app.profiles.driftedWarning");
  if (status === "unknown") return tr("app.profiles.unknownWarning");
}

export function reactivateProfile(
  backend: Backend,
  live: Models["State"] | undefined,
  signal?: AbortSignal,
) {
  const warning = publicationWarning(live?.syncStatus);
  if (warning) throw Error(tr("app.profiles.recheckInProfiles", { warning }));
  if (live?.syncStatus !== "in-sync" || !live.profile)
    throw Error(tr("app.profiles.noActiveProfile"));
  return activateProfile(backend, live, live.profile, true, signal);
}

export async function refreshProfileQueries(backend: Backend) {
  await Promise.all([
    ...["profiles", "state", "core", "revisions", "enhancements", "ip-info"].map((key) =>
      qc.invalidateQueries({ queryKey: sourceQueryKey(key, backend) }),
    ),
    qc.invalidateQueries({ queryKey: ["fleet-overview"] }),
  ]);
}
