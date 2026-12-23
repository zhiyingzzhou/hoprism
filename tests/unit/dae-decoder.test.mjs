import assert from "node:assert/strict";
import test from "node:test";
import { translate } from "../../apps/web/src/i18n/messages.ts";
import {
  decodeDaeListOrObject,
  decodeDaeObject,
} from "../../apps/web/src/views/dae/doc-helpers.ts";
import { recordKeys } from "../../apps/web/src/views/dae/formatters.ts";

const zhTranslate = (key) => translate("zh-CN", key);
const enTranslate = (key) => translate("en-US", key);

test("decodeDaeListOrObject accepts native JSON arrays, paginated envelopes, and empty arrays", () => {
  const groups = [{ id: "g1", name: "Work", member_count: 2 }];
  assert.deepEqual(decodeDaeListOrObject("groups", groups, zhTranslate), groups);
  assert.deepEqual(decodeDaeListOrObject("groups", [], enTranslate), []);

  const paginatedProviders = {
    providers: [{ id: "p1", name: "Sub A", status: "ok" }],
    next_cursor: null,
  };
  assert.deepEqual(
    decodeDaeListOrObject("providers", paginatedProviders, zhTranslate),
    paginatedProviders,
  );

  const dnsRules = { request: [{ domain: "example.com" }], response: [] };
  assert.deepEqual(decodeDaeListOrObject("dnsRules", dnsRules, enTranslate), dnsRules);

  assert.deepEqual(decodeDaeListOrObject("providers", { providers: [] }, enTranslate), {
    providers: [],
  });
  assert.deepEqual(decodeDaeListOrObject("dnsLog", { records: null }, zhTranslate), {
    records: null,
  });
});

test("decodeDaeListOrObject rejects invalid array elements, non-object shapes, unknown containers, and embedded errors with localized copy", () => {
  assert.throws(
    () => decodeDaeListOrObject("groups", [123], zhTranslate),
    new RegExp(translate("zh-CN", "dae.error.invalidListItem")),
  );
  assert.throws(
    () => decodeDaeListOrObject("groups", [null], enTranslate),
    new RegExp(translate("en-US", "dae.error.invalidListItem")),
  );
  assert.throws(
    () => decodeDaeListOrObject("groups", [["nested"]], zhTranslate),
    new RegExp(translate("zh-CN", "dae.error.invalidListItem")),
  );
  assert.throws(
    () => decodeDaeListOrObject("providers", { providers: ["bad"] }, enTranslate),
    new RegExp(translate("en-US", "dae.error.invalidListItem")),
  );
  assert.throws(
    () => decodeDaeListOrObject("groups", "not-json-object", zhTranslate),
    new RegExp(translate("zh-CN", "dae.error.unexpectedResponse")),
  );
  assert.throws(
    () => decodeDaeListOrObject("providers", null, enTranslate),
    new RegExp(translate("en-US", "dae.error.unexpectedResponse")),
  );
  assert.throws(
    () => decodeDaeListOrObject("providers", { items: [{ id: "p1" }] }, enTranslate),
    new RegExp(translate("en-US", "dae.error.unexpectedResponse")),
  );
  assert.throws(
    () => decodeDaeListOrObject("providers", {}, zhTranslate),
    new RegExp(translate("zh-CN", "dae.error.unexpectedResponse")),
  );
  assert.throws(
    () => decodeDaeListOrObject("groups", { error: { message: "permission denied" } }, enTranslate),
    /permission denied/,
  );
  assert.throws(
    () => decodeDaeListOrObject("providers", { error: { code: "READ_FAILED" } }, enTranslate),
    /READ_FAILED/,
  );
  assert.throws(
    () => decodeDaeListOrObject("providers", { status: "failed" }, zhTranslate),
    new RegExp(translate("zh-CN", "dae.error.unexpectedResponse")),
  );
});

test("decodeDaeObject requires JSON object and rejects arrays or error envelopes", () => {
  assert.deepEqual(decodeDaeObject({ lifecycle: { state: "running" } }, enTranslate), {
    lifecycle: { state: "running" },
  });
  assert.throws(
    () => decodeDaeObject([{ id: "g1" }], zhTranslate),
    new RegExp(translate("zh-CN", "dae.error.unexpectedResponse")),
  );
  assert.throws(
    () => decodeDaeObject({ status: "failed", message: "compile error" }, enTranslate),
    /compile error/,
  );
  assert.throws(
    () => decodeDaeObject({ status: "failed" }, zhTranslate),
    new RegExp(translate("zh-CN", "dae.error.unexpectedResponse")),
  );
  assert.throws(
    () => decodeDaeObject({ error: { code: "READ_FAILED" } }, enTranslate),
    /READ_FAILED/,
  );
});

test("recordKeys produces deterministic, refresh-stable, duplicate-safe keys", () => {
  const first = recordKeys("connections", [
    { id: "c1", network: "tcp", src: "1.1.1.1:1", dst: "2.2.2.2:443" },
    { id: "c2", network: "tcp", src: "1.1.1.1:2", dst: "2.2.2.2:443" },
  ]);
  const reordered = recordKeys("connections", [
    { id: "c2", network: "tcp", src: "1.1.1.1:2", dst: "2.2.2.2:443" },
    { id: "c3", network: "udp", src: "1.1.1.1:3", dst: "3.3.3.3:53" },
    { id: "c1", network: "tcp", src: "1.1.1.1:1", dst: "2.2.2.2:443" },
  ]);
  assert.equal(reordered[0], first[1]);
  assert.equal(reordered[2], first[0]);
  assert.equal(new Set(reordered).size, 3);

  const dupes = recordKeys("dnsRules", [
    { section: "request", expression: "domain:example.com" },
    { section: "request", expression: "domain:example.com" },
    { section: "response", expression: "domain:example.com" },
  ]);
  assert.equal(new Set(dupes).size, 3);
  assert.notEqual(dupes[0], dupes[1]);
});
