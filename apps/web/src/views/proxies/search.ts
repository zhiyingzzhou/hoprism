import type { RE2JS } from "re2js";
import { useEffect, useMemo, useState } from "react";
import { type Latency, settledLatency } from "../../lib/delay.ts";

export type SearchOptions = {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
};

export type Matcher = { test: (name: string) => boolean; valid: boolean };

export type TextHighlighter = {
  findFirst: (text: string) => [number, number] | null;
  findAll: (text: string, start: number, end: number) => Array<[number, number]>;
};

const regexMetaPattern = /[\\^$.*+?()[\]{}|]/;

let re2Module: typeof RE2JS | null = null;
let re2Promise: Promise<typeof RE2JS> | null = null;
const re2Waiters = new Set<() => void>();

export function ensureRE2(): Promise<typeof RE2JS> {
  if (re2Module) return Promise.resolve(re2Module);
  if (!re2Promise) {
    re2Promise = import("re2js")
      .then((mod) => {
        re2Module = mod.RE2JS;
        for (const notify of re2Waiters) notify();
        re2Waiters.clear();
        return mod.RE2JS;
      })
      .catch((error) => {
        re2Promise = null;
        throw error;
      });
  }
  return re2Promise;
}

export function needsRE2(text: string, options: SearchOptions = {}, tokens = false): boolean {
  const query = text.trim();
  if (!query) return false;
  if (options.regex) return true;
  if (tokens) return regexMetaPattern.test(query);
  return false;
}

export function useRE2(needed: boolean): boolean {
  const [ready, setReady] = useState(() => re2Module !== null);
  useEffect(() => {
    if (!needed || re2Module) {
      if (re2Module && !ready) setReady(true);
      return;
    }
    let active = true;
    const onReady = () => {
      if (active) setReady(true);
    };
    re2Waiters.add(onReady);
    void ensureRE2()
      .then(onReady)
      .catch((error) => console.error("Unable to load RE2", error));
    return () => {
      active = false;
      re2Waiters.delete(onReady);
    };
  }, [needed, ready]);
  return ready;
}

function escapeLiteralRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function patternFor(text: string, options: SearchOptions): RE2JS {
  const RE2 = re2Module;
  if (!RE2) {
    throw new Error("RE2 not loaded");
  }
  const literal = RE2.quote(text);
  return RE2.compile(
    options.regex ? text : options.wholeWord ? `\\b${literal}\\b` : literal,
    options.matchCase ? 0 : RE2.CASE_INSENSITIVE,
  );
}

export function highlightExpression(
  text: string,
  options: SearchOptions,
): TextHighlighter | undefined {
  const query = text.trim();
  if (!query) return undefined;
  if (!options.regex && !options.wholeWord) {
    const matchCase = options.matchCase === true;
    const needle = matchCase ? query : query.toLowerCase();
    const len = needle.length;
    return {
      findFirst: (value) => {
        const hay = matchCase ? value : value.toLowerCase();
        const idx = hay.indexOf(needle);
        return idx >= 0 ? [idx, idx + len] : null;
      },
      findAll: (value, start, end) => {
        const hay = matchCase ? value : value.toLowerCase();
        const ranges: Array<[number, number]> = [];
        let cursor = start;
        while (cursor < end) {
          const idx = hay.indexOf(needle, cursor);
          if (idx < 0 || idx >= end) break;
          const to = Math.min(idx + len, end);
          ranges.push([idx, to]);
          cursor = to;
        }
        return ranges;
      },
    };
  }
  if (!options.regex && options.wholeWord) {
    const flags = options.matchCase ? "g" : "gi";
    const re = new RegExp(`\\b${escapeLiteralRegExp(query)}\\b`, flags);
    return {
      findFirst: (value) => {
        re.lastIndex = 0;
        const m = re.exec(value);
        return m ? [m.index, m.index + m[0].length] : null;
      },
      findAll: (value, start, end) => {
        re.lastIndex = start;
        const ranges: Array<[number, number]> = [];
        let m = re.exec(value);
        while (m && m.index < end) {
          const to = Math.min(m.index + m[0].length, end);
          if (to > m.index) ranges.push([m.index, to]);
          if (to >= end || m[0].length === 0) break;
          m = re.exec(value);
        }
        return ranges;
      },
    };
  }
  if (!re2Module) return undefined;
  try {
    const compiled = patternFor(query, options);
    return {
      findFirst: (value) => {
        const matcher = compiled.matcher(value);
        return matcher.find() ? [matcher.start(), matcher.end()] : null;
      },
      findAll: (value, start, end) => {
        const matcher = compiled.matcher(value);
        const ranges: Array<[number, number]> = [];
        let found = matcher.find(start);
        while (found && matcher.start() < end) {
          const from = matcher.start();
          const to = Math.min(matcher.end(), end);
          if (to > from) ranges.push([from, to]);
          if (to >= end) break;
          found = matcher.find();
        }
        return ranges;
      },
    };
  } catch {
    return undefined;
  }
}

export function searchMatcher(text: string, options: SearchOptions = {}, tokens = false): Matcher {
  const query = text.trim();
  if (!query) return { test: () => true, valid: true };
  if (!options.regex && !options.wholeWord && !tokens) {
    const matchCase = options.matchCase === true;
    const needle = matchCase ? query : query.toLowerCase();
    return {
      valid: true,
      test: (name) => (matchCase ? name : name.toLowerCase()).includes(needle),
    };
  }
  if (!options.regex && options.wholeWord && !tokens) {
    const re = new RegExp(`\\b${escapeLiteralRegExp(query)}\\b`, options.matchCase ? "" : "i");
    return {
      valid: true,
      test: (name) => re.test(name),
    };
  }
  if (tokens) {
    const parts = query.split(/\s+/);
    const hasRegexToken = options.regex === true || parts.some((p) => regexMetaPattern.test(p));
    if (!hasRegexToken && !options.wholeWord) {
      const matchCase = options.matchCase === true;
      const needles = parts.map((p) => (matchCase ? p : p.toLowerCase()));
      return {
        valid: true,
        test: (name) => {
          const hay = matchCase ? name : name.toLowerCase();
          return needles.every((needle) => hay.includes(needle));
        },
      };
    }
    if (!re2Module) {
      return { valid: true, test: () => false };
    }
    try {
      const compiled = parts.map((part) => patternFor(part, { ...options, regex: true }));
      return {
        valid: true,
        test: (name) => compiled.every((pattern) => pattern.test(name)),
      };
    } catch {
      return { valid: false, test: () => false };
    }
  }
  if (!re2Module) {
    return { valid: true, test: () => false };
  }
  try {
    const pattern = patternFor(query, options);
    return {
      valid: true,
      test: (name) => pattern.test(name),
    };
  } catch {
    return { valid: false, test: () => false };
  }
}

export function useSearchMatcher(
  text: string,
  options: SearchOptions = {},
  tokens = false,
): Matcher {
  const re2Ready = useRE2(needsRE2(text, options, tokens));
  return useMemo(() => {
    void re2Ready;
    return searchMatcher(text, options, tokens);
  }, [text, options, tokens, re2Ready]);
}

export function useHighlightExpression(
  text: string,
  options: SearchOptions = {},
): TextHighlighter | undefined {
  const re2Ready = useRE2(Boolean(text.trim()) && options.regex === true);
  return useMemo(() => {
    void re2Ready;
    return highlightExpression(text, options);
  }, [text, options, re2Ready]);
}

export function nodeMatcher(
  query: string,
  options: SearchOptions,
  typeOf: (name: string) => string | undefined,
  delayOf: (name: string) => Latency,
): Matcher {
  const threshold = /delay([=<>])(\d+|timeout|error)/i.exec(query);
  if (threshold?.[1] && threshold[2]) {
    const [, operator, raw] = threshold,
      token = raw.toLowerCase();
    const target = Number(token);
    return {
      valid: true,
      test: (name) => {
        const result = settledLatency(delayOf(name));
        if (token === "error" || token === "timeout")
          return operator === "=" && result.state === token;
        if (result.state !== "measured") return false;
        const ms = result.ms;
        return operator === "=" ? ms === target : operator === "<" ? ms < target : ms > target;
      },
    };
  }
  const protocol = /type=(.*)/i.exec(query)?.[1]?.toLowerCase();
  if (protocol !== undefined)
    return {
      valid: true,
      test: (name) => (typeOf(name) ?? "").toLowerCase().includes(protocol),
    };
  return searchMatcher(query, options);
}
