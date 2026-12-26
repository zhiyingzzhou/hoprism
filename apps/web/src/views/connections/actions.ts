import pLimit from "p-limit";
import { ApiError, type Backend } from "@/lib/api";
import { core } from "@/lib/queries/core";
import { tr } from "../../i18n/messages.ts";

export async function closeConnections(
  backend: Backend,
  ids: readonly string[],
  signal?: AbortSignal,
) {
  const targets = [...new Set(ids)];
  if (!targets.length) return;
  if (backend.kind !== "dae") {
    try {
      signal?.throwIfAborted();
      const counts = await core(backend, "closeBatch", { body: { ids: targets } }, signal);
      signal?.throwIfAborted();
      if (counts.closed + counts.missing + counts.failed !== targets.length)
        throw new Error(tr("app.core.invalidResponse"));
      if (counts.failed) throw new Error(tr("conn.closeBatchFailed", counts));
      return;
    } catch (error) {
      // Only panels predating closeBatch are safe to retry one ID at a time.
      if (
        signal?.aborted ||
        !(error instanceof ApiError) ||
        error.status !== 400 ||
        error.code !== "CORE_UNSUPPORTED_OP"
      )
        throw error;
    }
  }
  const limit = pLimit({ concurrency: 4, rejectOnClear: true });
  let changed: ApiError | undefined;
  const replies = await Promise.allSettled(
    targets.map((name) =>
      limit(async () => {
        try {
          signal?.throwIfAborted();
          await core(backend, "close", { name }, signal);
        } catch (error) {
          if (error instanceof ApiError && error.controller?.reason === "source_changed") {
            changed = error;
            limit.clearQueue();
          }
          throw error;
        }
      }),
    ),
  );
  signal?.throwIfAborted();
  if (changed) throw changed;
  const failures = replies.filter((reply) => reply.status === "rejected").length;
  if (failures)
    throw new Error(
      tr("conn.closePartialFailed", { sent: targets.length - failures, failed: failures }),
    );
}
