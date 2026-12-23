import { api, type Backend, qc, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import type { Hop } from "@/lib/queries/profiles";

export async function publishChain(
  backend: Backend,
  expectedVersion: string,
  profile: string,
  group: string,
  hops: Hop[],
) {
  const next = await value(
    api.PUT("/backends/{backend}/state", {
      ...sourceRequest(backend),
      body: { profile, group, hops, expectedVersion },
    }),
  );
  qc.setQueriesData({ queryKey: sourceQueryKey("state", backend), exact: true }, next);
  await Promise.all([
    ...["core", "revisions", "ip-info"].map((key) =>
      qc.invalidateQueries({ queryKey: sourceQueryKey(key, backend) }),
    ),
    qc.invalidateQueries({ queryKey: ["fleet-overview"] }),
  ]);
}
