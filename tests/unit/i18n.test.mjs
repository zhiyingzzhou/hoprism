import assert from "node:assert/strict";
import test from "node:test";
import {
  dictionaries,
  localizeProblemReason,
  resolveLanguage,
  translate,
} from "../../apps/web/src/i18n/messages.ts";

test("zh-CN and en-US dictionaries have identical keys and non-empty strings", () => {
  const zhKeys = Object.keys(dictionaries["zh-CN"]).sort();
  const enKeys = Object.keys(dictionaries["en-US"]).sort();
  assert.deepEqual(enKeys, zhKeys);
  const placeholders = (text) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
  for (const key of zhKeys) {
    assert.ok(dictionaries["zh-CN"][key].trim().length > 0, `empty zh-CN key: ${key}`);
    assert.ok(dictionaries["en-US"][key].trim().length > 0, `empty en-US key: ${key}`);
    assert.deepEqual(
      placeholders(dictionaries["en-US"][key]),
      placeholders(dictionaries["zh-CN"][key]),
      `placeholder mismatch for key: ${key}`,
    );
  }
});

test("translate interpolates variables and localizeProblemReason maps known reasons", () => {
  assert.equal(translate("en-US", "fleet.profiles", { count: 4 }), "Profiles 4");
  assert.equal(translate("zh-CN", "fleet.profiles", { count: 4 }), "订阅 4");
  assert.equal(resolveLanguage("en-US"), "en-US");
  assert.equal(resolveLanguage("zh-CN"), "zh-CN");
  assert.match(localizeProblemReason("en-US", "source_changed"), /Controller source changed/);
  assert.equal(localizeProblemReason("en-US", "unknown_reason", "raw error"), "raw error");
});
