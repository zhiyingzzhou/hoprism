export class LogCursor {
  private ringId?: string;
  private lastSeq = 0;

  replayUrl(url: URL, limit?: number) {
    if (url.searchParams.get("replay") === "false" && !this.lastSeq) return url.href;
    if (limit && !this.lastSeq) url.searchParams.set("limit", String(limit));
    url.searchParams.set("replay", "1");
    if (this.ringId) url.searchParams.set("ringId", this.ringId);
    if (this.lastSeq) url.searchParams.set("since", String(this.lastSeq));
    return url.href;
  }

  // Unnumbered frames remain visible without advancing the replay cursor.
  next(frame: unknown): number | undefined {
    if (!frame || typeof frame !== "object") return undefined;
    const { seq, ringId } = frame as { seq?: unknown; ringId?: unknown };
    if (typeof seq !== "number" || !Number.isFinite(seq) || seq <= 0) return 0;
    if (typeof ringId === "string" && ringId && ringId !== this.ringId) {
      this.ringId = ringId;
      this.lastSeq = 0;
    }
    if (seq <= this.lastSeq) return undefined;
    this.lastSeq = seq;
    return seq;
  }
}
