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
      await core(backend, "closeBatch", { body: { ids: targets } }, signal);
      return;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof ApiError && error.controller?.reason === "source_changed") throw error;
      if (error instanceof ApiError && error.status === 403) throw error;
      // Fall through to individual close calls for older/incompatible servers or unit mocks.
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
