import assert from "node:assert/strict";
import test from "node:test";
import {
  countryFlag,
  countryName,
  formatRegion,
  normalizeCountryCode,
} from "../../apps/web/src/lib/region.ts";

test("normalizeCountryCode filters blank, malformed, and placeholder codes", () => {
  assert.equal(normalizeCountryCode("au"), "AU");
  assert.equal(normalizeCountryCode(" jp "), "JP");
  assert.equal(normalizeCountryCode("XX"), "");
  assert.equal(normalizeCountryCode("zz"), "");
  assert.equal(normalizeCountryCode("USA"), "");
  assert.equal(normalizeCountryCode(""), "");
});

test("countryFlag converts valid alpha-2 codes to Unicode flag emoji", () => {
  assert.equal(countryFlag("au"), "🇦🇺");
  assert.equal(countryFlag("JP"), "🇯🇵");
  assert.equal(countryFlag("US"), "🇺🇸");
  assert.equal(countryFlag("XX"), "");
  assert.equal(countryFlag("invalid"), "");
});

test("countryName and formatRegion return localized names and structured region data", () => {
  assert.equal(countryName("AU", "zh-CN"), "澳大利亚");
  assert.equal(countryName("JP", "zh-CN"), "日本");
  assert.equal(countryName("AU", "en-US"), "Australia");
  assert.equal(countryName("JP", "en-US"), "Japan");

  assert.deepEqual(formatRegion("au", "zh-CN"), {
    code: "AU",
    flag: "🇦🇺",
    name: "澳大利亚",
  });
  assert.deepEqual(formatRegion("jp", "en-US"), {
    code: "JP",
    flag: "🇯🇵",
    name: "Japan",
  });
  assert.equal(formatRegion("ZZ", "zh-CN"), null);
});
