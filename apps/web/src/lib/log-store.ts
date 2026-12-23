import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import ReconnectingWebSocket from "reconnecting-websocket";
import { api, type Backend, value } from "./api";
import { checkStreamSession, currentSource, rejectSource } from "./backend-sources";
import { LogCursor } from "./log-cursor";
import { maxLogEntries } from "./preferences";
import { sourceKey, sourceRequest } from "./source-identity";
import { dispatchStream, observeStreamNetwork, reconnectOptions } from "./stream-network";
import { showNotice } from "./toast-store";

export type StreamStatus = "connecting" | "open" | "offline";

export type LogEntry = {
  id: number;
  type: string;
  payload: string;
  time: string;
  timestamp?: string;
};

export type LogSnapshot = {
  entries: LogEntry[];
  status: StreamStatus;
  receivedTotal: number;
};

type WireLogFrame = {
  seq?: unknown;
  ringId?: unknown;
  time?: unknown;
  type?: unknown;
  payload?: unknown;
  replay?: unknown;
  entries?: unknown;
};

type SourceLogBucket = {
  key: string;
  backend: Backend;
  cap: number;
  entries: LogEntry[];
  status: StreamStatus;
  receivedTotal: number;
  cursor: LogCursor;
  lastAssignedId: number;
  snapshot: LogSnapshot;
  listeners: Set<() => void>;
  connections: number;
  offlineSuspended: boolean;
  socket: ReconnectingWebSocket | null;
  pending: string[];
  oldest: number;
  timer: number | undefined;
};

const buckets = new Map<string, SourceLogBucket>();
const maxIdleBuckets = 6;
const emptySnapshot: LogSnapshot = { entries: [], status: "connecting", receivedTotal: 0 };

function pruneIdleBuckets() {
  const idleKeys: string[] = [];
  for (const [key, entry] of buckets) {
    if (entry.connections <= 0 && entry.listeners.size === 0 && !entry.socket) {
      idleKeys.push(key);
    }
  }
  while (idleKeys.length > maxIdleBuckets) {
    const oldest = idleKeys.shift();
    if (oldest) buckets.delete(oldest);
  }
}
let networkListenersAttached = false;

function ensureNetworkListeners() {
  if (networkListenersAttached || typeof window === "undefined") return;
  networkListenersAttached = true;

  observeStreamNetwork(
    () => {
      for (const bucket of buckets.values()) {
        if (bucket.connections <= 0) continue;
        flushBucket(bucket);
        closeSocket(bucket);
        bucket.offlineSuspended = true;
        if (bucket.status !== "offline") {
          bucket.status = "offline";
          emit(bucket);
        }
      }
    },
    () => {
      for (const bucket of buckets.values()) {
        if (bucket.connections <= 0) continue;
        if (!currentSource(bucket.backend.id, bucket.backend.sourceVersion)) continue;
        if (bucket.offlineSuspended || !bucket.socket) {
          bucket.offlineSuspended = false;
          openSocket(bucket);
        } else if (bucket.status === "offline") {
          bucket.socket.reconnect();
        }
      }
    },
  );
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function formatLogTime(raw: unknown): { time: string; timestamp?: string } {
  if (typeof raw !== "string" || !raw) {
    return { time: formatClock(new Date()) };
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return { time: formatClock(parsed), timestamp: raw };
    }
  }
  return { time: raw };
}

export function formatLogDetailTime(entry: LogEntry): string {
  if (entry.timestamp) {
    const parsed = new Date(entry.timestamp);
    if (!Number.isNaN(parsed.getTime())) {
      return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())} ${formatClock(parsed)}`;
    }
  }
  return entry.time;
}

function buildLogsUrl({ backend, cursor, cap }: SourceLogBucket): string {
  const url = new URL(`/api/backends/${encodeURIComponent(backend.id)}/stream/logs`, location.href);
  if (backend.sourceVersion) url.searchParams.set("sourceVersion", backend.sourceVersion);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return cursor.replayUrl(url, Math.min(maxLogEntries, cap));
}

function emit(bucket: SourceLogBucket) {
  bucket.snapshot = {
    entries: bucket.entries,
    status: bucket.status,
    receivedTotal: bucket.receivedTotal,
  };
  dispatchStream(bucket.listeners, (listener) => listener());
}

function clearPending(bucket: SourceLogBucket) {
  if (bucket.timer !== undefined) {
    window.clearTimeout(bucket.timer);
    bucket.timer = undefined;
  }
  bucket.pending = [];
  bucket.oldest = 0;
}

function appendParsedFrames(bucket: SourceLogBucket, frames: WireLogFrame[]) {
  if (!frames.length) return;
  const incoming: LogEntry[] = [];
  let fallbackClock: string | undefined;

  for (const frame of frames) {
    const seq = bucket.cursor.next(frame);
    if (seq === undefined) continue;
    const id = Math.max(seq, bucket.lastAssignedId + 1);
    bucket.lastAssignedId = id;

    let time: string;
    let timestamp: string | undefined;
    if (typeof frame.time === "string" && frame.time) {
      ({ time, timestamp } = formatLogTime(frame.time));
    } else {
      fallbackClock ??= formatClock(new Date());
      time = fallbackClock;
    }

    incoming.push({
      id,
      type: String(frame.type || "info"),
      payload: String(frame.payload ?? ""),
      time,
      ...(timestamp ? { timestamp } : {}),
    });
  }

  if (!incoming.length) return;
  bucket.receivedTotal += incoming.length;
  const limit = maxLogEntries;
  const start = incoming.length > limit ? incoming.length - limit : 0;
  const addCount = incoming.length - start;
  const keepCount = Math.min(bucket.entries.length, limit - addCount);
  const next = new Array<LogEntry>(addCount + keepCount);
  for (let i = 0; i < addCount; i++) {
    next[i] = incoming[incoming.length - 1 - i] as LogEntry;
  }
  for (let i = 0; i < keepCount; i++) {
    next[addCount + i] = bucket.entries[i] as LogEntry;
  }
  bucket.entries = next;
  emit(bucket);
}

function flushBucket(bucket: SourceLogBucket) {
  const frames: WireLogFrame[] = [];
  for (let offset = 0; offset < bucket.pending.length; offset++) {
    const payload = bucket.pending[(bucket.oldest + offset) % bucket.pending.length];
    if (payload === undefined) continue;
    try {
      const parsed = JSON.parse(payload) as WireLogFrame;
      if (parsed?.replay === true && Array.isArray(parsed.entries)) {
        frames.push(...(parsed.entries as WireLogFrame[]));
      } else {
        frames.push(parsed);
      }
    } catch {}
  }
  clearPending(bucket);
  appendParsedFrames(bucket, frames);
}

function closeSocket(bucket: SourceLogBucket) {
  const socket = bucket.socket;
  if (!socket) return;
  bucket.socket = null;
  socket.onopen = socket.onmessage = socket.onclose = null;
  clearPending(bucket);
  socket.close();
}

function openSocket(bucket: SourceLogBucket) {
  ensureNetworkListeners();
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    bucket.offlineSuspended = true;
    if (bucket.status !== "offline") {
      bucket.status = "offline";
      emit(bucket);
    }
    return;
  }
  bucket.offlineSuspended = false;
  if (bucket.socket) return;
  if (bucket.status !== "connecting") {
    bucket.status = "connecting";
    emit(bucket);
  }
  const socket = new ReconnectingWebSocket(() => buildLogsUrl(bucket), [], reconnectOptions);
  bucket.socket = socket;

  socket.onopen = () => {
    if (bucket.socket !== socket) return;
    if (bucket.status !== "open") {
      bucket.status = "open";
      emit(bucket);
    }
  };

  socket.onclose = (event) => {
    if (bucket.socket !== socket) return;
    const { id, sourceVersion } = bucket.backend;
    checkStreamSession(socket.retryCount);
    if (event.code === 4009) {
      closeSocket(bucket);
      if (bucket.status !== "offline") {
        bucket.status = "offline";
        emit(bucket);
      }
      bucket.listeners.clear();
      buckets.delete(bucket.key);
      rejectSource(id, sourceVersion);
      return;
    }
    flushBucket(bucket);
    if (bucket.status !== "offline") {
      bucket.status = "offline";
      emit(bucket);
    }
  };

  socket.onmessage = ({ data }) => {
    if (bucket.socket !== socket || typeof data !== "string") return;
    // Fast-path replay batches immediately so first paint has zero artificial delay.
    if (data.startsWith('{"replay":true,')) {
      try {
        const parsed = JSON.parse(data) as WireLogFrame;
        if (parsed?.replay === true && Array.isArray(parsed.entries)) {
          appendParsedFrames(bucket, parsed.entries as WireLogFrame[]);
          return;
        }
      } catch {}
    }
    const capacity = maxLogEntries;
    if (bucket.pending.length < capacity) bucket.pending.push(data);
    else {
      bucket.pending[bucket.oldest] = data;
      bucket.oldest = (bucket.oldest + 1) % capacity;
    }
    bucket.timer ??= window.setTimeout(() => flushBucket(bucket), 80);
  };
}

function ensureBucket(backend: Backend, cap: number): SourceLogBucket {
  const key = sourceKey(backend);
  let bucket = buckets.get(key);
  if (bucket) {
    buckets.delete(key);
    buckets.set(key, bucket);
  }
  if (!bucket) {
    bucket = {
      key,
      backend,
      cap,
      entries: [],
      status: "connecting",
      receivedTotal: 0,
      cursor: new LogCursor(),
      lastAssignedId: 0,
      snapshot: emptySnapshot,
      listeners: new Set(),
      connections: 0,
      offlineSuspended: false,
      socket: null,
      pending: [],
      oldest: 0,
      timer: undefined,
    };
    buckets.set(key, bucket);
  } else {
    bucket.backend = backend;
    bucket.cap = cap;
  }
  pruneIdleBuckets();
  return bucket;
}

export function discardAllLogs() {
  for (const bucket of buckets.values()) {
    closeSocket(bucket);
    bucket.entries = [];
    bucket.snapshot = emptySnapshot;
    bucket.listeners.clear();
  }
  buckets.clear();
}
export function discardLogStore(id: string, version: string) {
  const key = sourceKey({ id, sourceVersion: version });
  const bucket = buckets.get(key);
  if (!bucket) return;
  closeSocket(bucket);
  if (bucket.status !== "offline") {
    bucket.status = "offline";
    emit(bucket);
  }
  bucket.listeners.clear();
  buckets.delete(key);
}

export async function clearBackendLogs(backend: Backend): Promise<boolean> {
  const bucket = buckets.get(sourceKey(backend));
  if (bucket?.pending.length) flushBucket(bucket);
  const lastId = bucket?.lastAssignedId ?? 0;
  try {
    await value(api.DELETE("/backends/{backend}/logs", sourceRequest(backend)));
  } catch (error) {
    showNotice(error instanceof Error ? error.message : String(error), "error");
    return false;
  }
  const currentBucket = buckets.get(sourceKey(backend));
  if (currentBucket) {
    currentBucket.entries = currentBucket.entries.filter((entry) => entry.id > lastId);
    emit(currentBucket);
  }
  return true;
}

export function useLogStream(backend: Backend, cap: number, freezeEntries = false): LogSnapshot {
  const { id, sourceVersion } = backend;
  const key = sourceKey(backend);

  const latestRef = useRef({ backend, cap });
  const frozenRef = useRef<LogSnapshot | null>(null);
  useLayoutEffect(() => {
    latestRef.current = { backend, cap };
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.cap = cap;
      bucket.backend = backend;
    }
  }, [key, backend, cap]);
  if (!freezeEntries) {
    frozenRef.current = null;
  } else if (!frozenRef.current) {
    frozenRef.current = buckets.get(key)?.snapshot ?? emptySnapshot;
  }

  useEffect(() => {
    if (!currentSource(id, sourceVersion)) return;
    const active = ensureBucket(latestRef.current.backend, latestRef.current.cap);
    active.connections += 1;
    openSocket(active);
    return () => {
      active.connections -= 1;
      if (active.connections <= 0) {
        active.connections = 0;
        active.offlineSuspended = false;
        flushBucket(active);
        closeSocket(active);
        if (active.status !== "connecting") {
          active.status = "connecting";
          emit(active);
        }
        pruneIdleBuckets();
      }
    };
  }, [id, sourceVersion]);

  const subscribe = useCallback(
    (listener: () => void) => {
      const target =
        buckets.get(key) ?? ensureBucket(latestRef.current.backend, latestRef.current.cap);
      target.listeners.add(listener);
      return () => {
        target.listeners.delete(listener);
      };
    },
    [key],
  );

  const getSnapshot = useCallback(() => {
    const current = buckets.get(key)?.snapshot ?? emptySnapshot;
    if (!freezeEntries) return current;
    if (frozenRef.current && frozenRef.current.status === current.status) return frozenRef.current;
    frozenRef.current = frozenRef.current
      ? { ...frozenRef.current, status: current.status }
      : current;
    return frozenRef.current;
  }, [key, freezeEntries]);

  return useSyncExternalStore(subscribe, getSnapshot);
}
