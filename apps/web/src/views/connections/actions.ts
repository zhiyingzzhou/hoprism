import pLimit from "p-limit";
import { ApiError, type Backend } from "@/lib/api";
import { core } from "@/lib/queries/core";
import { tr } from "../../i18n/messages.ts";
export async function closeConnections(
  backend: Backend,
  ids: readonly string[],
  signal?: AbortSignal,
) {
  const limit = pLimit({ concurrency: 4, rejectOnClear: true });
  const targets = [...new Set(ids)];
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
