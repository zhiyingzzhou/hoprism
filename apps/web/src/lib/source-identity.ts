import type { Backend } from "./api";

export const sourceKey = (backend: Pick<Backend, "id" | "sourceVersion">) =>
  JSON.stringify([backend.id, backend.sourceVersion ?? ""]);

export const sourceQueryKey = (
  name: string,
  backend: Pick<Backend, "id" | "sourceVersion">,
  ...parts: unknown[]
) => [name, backend.id, backend.sourceVersion ?? "", ...parts];

export const sourceHeaders = (backend: Pick<Backend, "sourceVersion">) => ({
  "X-Hoprism-Source": backend.sourceVersion,
});

export const sourceRequest = <Path extends Record<string, string> = Record<never, never>>(
  backend: Pick<Backend, "id" | "sourceVersion">,
  path?: Path,
) => ({
  params: {
    path: { ...(path as Path), backend: backend.id },
    header: sourceHeaders(backend),
  },
});

export function revisionRequest<Path extends Record<string, string> = Record<never, never>>(
  backend: Pick<Backend, "id" | "sourceVersion">,
  revision: string,
  path?: Path,
) {
  const { params } = sourceRequest(backend, path);
  return {
    params: { path: params.path, header: { ...params.header, "X-Hoprism-Revision": revision } },
  };
}
