import ReconnectingWebSocket from "reconnecting-websocket";
import { checkStreamSession, currentSource } from "./backend-sources";
import { LogCursor } from "./log-cursor";
import { maxLogEntries } from "./preferences";
import { dispatchStream, observeStreamNetwork, reconnectOptions } from "./stream-network";

export type StreamTopic = "connections" | "traffic" | "logs" | "memory" | "events";
type StreamStatus = "connecting" | "open" | "offline";
type Subscriber = {
  status: (value: StreamStatus) => void;
  receive: (frames: unknown[]) => void;
};

type StreamHandle = {
  backend: string;
  sourceVersion: string | undefined;
  subscribe: (listener: Subscriber) => () => void;
  close: () => void;
  suspendOffline: () => void;
  resumeOnline: () => void;
};

const streams = new Map<string, StreamHandle>();
let networkListenersAttached = false;

function ensureNetworkListeners() {
  if (networkListenersAttached || typeof window === "undefined") return;
  networkListenersAttached = true;

  observeStreamNetwork(
    () => {
      for (const stream of streams.values()) stream.suspendOffline();
    },
    () => {
      for (const stream of streams.values()) stream.resumeOnline();
    },
  );
}

function openStream(
  url: string,
  backend: string,
  sourceVersion: string | undefined,
  topic: StreamTopic,
  changed: () => void,
): StreamHandle {
  const replayDisabled = topic === "logs" && new URL(url).searchParams.get("replay") === "false";
  const cursor = topic === "logs" && !replayDisabled ? new LogCursor() : null;
  const ordered = topic === "logs" || topic === "events";
  const capacity = ordered ? maxLogEntries : 1;
  const listeners = new Set<Subscriber>();
  let socket: ReconnectingWebSocket | null = null;
  let status: StreamStatus = "connecting";
  let pending: string[] = [];
  let oldest = 0;
  let timer: number | undefined;
  let latest: unknown[] | undefined;
  let closed = false;
  let offlineSuspended = false;

  function clearPending() {
    window.clearTimeout(timer);
    timer = undefined;
    pending = [];
    oldest = 0;
  }

  function flush() {
    const frames: unknown[] = [];
    for (let offset = 0; offset < pending.length; offset++) {
      const payload = pending[(oldest + offset) % pending.length];
      if (payload === undefined) continue;
      try {
        const parsed = JSON.parse(payload);
        if (
          ordered &&
          parsed &&
          typeof parsed === "object" &&
          (parsed as { replay?: unknown }).replay === true &&
          Array.isArray((parsed as { entries?: unknown }).entries)
        ) {
          frames.push(...(parsed as { entries: unknown[] }).entries);
        } else {
          frames.push(parsed);
        }
      } catch {}
    }
    clearPending();
    const batch = cursor ? frames.filter((frame) => cursor.next(frame) !== undefined) : frames;
    if (!batch.length) return;
    if (!ordered) latest = batch;
    dispatchStream(listeners, (listener) => listener.receive(batch));
  }

  function notify(value: StreamStatus) {
    status = value;
    dispatchStream(listeners, (listener) => listener.status(value));
  }

  function detachSocket() {
    if (!socket) return;
    const active = socket;
    socket = null;
    active.onopen = active.onmessage = active.onclose = null;
    active.close();
  }

  function connectSocket() {
    ensureNetworkListeners();
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      offlineSuspended = true;
      notify("offline");
      return;
    }
    offlineSuspended = false;
    if (socket || closed) return;
    notify("connecting");
    const next = new ReconnectingWebSocket(
      cursor ? () => cursor.replayUrl(new URL(url)) : url,
      [],
      reconnectOptions,
    );
    socket = next;

    next.onopen = () => {
      if (socket !== next) return;
      notify("open");
    };
    next.onclose = (event) => {
      if (socket !== next) return;
      checkStreamSession(next.retryCount);
      if (event.code === 4009) {
        close();
        changed();
        return;
      }
      if (ordered) flush();
      else clearPending();
      latest = undefined;
      notify("offline");
    };
    next.onmessage = ({ data }) => {
      if (socket !== next || typeof data !== "string") return;
      if (pending.length < capacity) pending.push(data);
      else {
        pending[oldest] = data;
        oldest = (oldest + 1) % capacity;
      }
      timer ??= window.setTimeout(flush, ordered ? 160 : 80);
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    streams.delete(url);
    clearPending();
    latest = undefined;
    notify("offline");
    listeners.clear();
    detachSocket();
  }

  function suspendOffline() {
    if (closed || !listeners.size) return;
    if (ordered) flush();
    else clearPending();
    detachSocket();
    offlineSuspended = true;
    notify("offline");
  }

  function resumeOnline() {
    if (closed || !listeners.size) return;
    if (!currentSource(backend, sourceVersion)) return;
    if (offlineSuspended || !socket) {
      offlineSuspended = false;
      connectSocket();
    } else if (status === "offline") {
      socket.reconnect();
    }
  }

  connectSocket();

  function subscribe(listener: Subscriber) {
    listeners.add(listener);
    listener.status(status);
    if (latest) listener.receive(latest);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) close();
    };
  }
  return { backend, sourceVersion, subscribe, close, suspendOffline, resumeOnline };
}

export function closeAllStreams() {
  for (const stream of streams.values()) stream.close();
  streams.clear();
}
export function closeSourceStreams(backend: string, sourceVersion: string) {
  for (const stream of streams.values()) {
    if (stream.backend === backend && (stream.sourceVersion ?? "") === sourceVersion)
      stream.close();
  }
}

export function subscribeStream(
  backend: string,
  sourceVersion: string | undefined,
  topic: StreamTopic,
  changed: () => void,
  listener: Subscriber,
  params?: Record<string, string>,
) {
  const url = new URL(
    `/api/backends/${encodeURIComponent(backend)}/stream/${topic}`,
    location.href,
  );
  if (sourceVersion) url.searchParams.set("sourceVersion", sourceVersion);
  if (params) {
    for (const [key, val] of Object.entries(params).sort(([a], [b]) => a.localeCompare(b))) {
      url.searchParams.set(key, val);
    }
  }
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  let stream = streams.get(url.href);
  if (!stream) {
    stream = openStream(url.href, backend, sourceVersion, topic, changed);
    streams.set(url.href, stream);
  }
  return stream.subscribe(listener);
}
