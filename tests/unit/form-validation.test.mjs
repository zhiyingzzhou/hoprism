import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanFieldLabel,
  describeControlValidity,
  isControlEmpty,
  mergeDescribedBy,
  validateControl,
} from "../../apps/web/src/lib/form-validation-core.ts";

function fakeControl(overrides = {}) {
  return {
    tagName: "INPUT",
    type: "text",
    required: false,
    disabled: false,
    value: "",
    min: "",
    max: "",
    step: "",
    minLength: -1,
    maxLength: -1,
    validationMessage: "",
    validity: {
      valid: true,
      customError: false,
      valueMissing: false,
      typeMismatch: false,
      badInput: false,
      rangeUnderflow: false,
      rangeOverflow: false,
      stepMismatch: false,
      tooShort: false,
      tooLong: false,
      patternMismatch: false,
    },
    ...overrides,
  };
}

test("cleanFieldLabel strips whitespace and trailing colons", () => {
  assert.equal(cleanFieldLabel("  控制器地址： "), "控制器地址");
  assert.equal(cleanFieldLabel("Webhook URL:"), "Webhook URL");
  assert.equal(cleanFieldLabel(null), "");
});

test("isControlEmpty catches whitespace-only required text inputs while preserving password spaces", () => {
  assert.equal(isControlEmpty(fakeControl({ required: true, value: "   " })), true);
  assert.equal(
    isControlEmpty(fakeControl({ required: true, type: "password", value: "   " })),
    false,
  );
  assert.equal(isControlEmpty(fakeControl({ required: true, type: "password", value: "" })), true);
  assert.equal(isControlEmpty(fakeControl({ required: false, value: "" })), false);
});

test("describeControlValidity maps standard ValidityState flags to clear Chinese messages", () => {
  assert.equal(
    describeControlValidity(
      fakeControl({
        required: true,
        validity: { ...fakeControl().validity, valid: false, valueMissing: true },
      }),
      "控制器地址",
    ),
    "请填写控制器地址",
  );
  assert.equal(
    describeControlValidity(
      fakeControl({
        type: "url",
        validity: { ...fakeControl().validity, valid: false, typeMismatch: true },
      }),
      "控制器地址",
    ),
    "请输入有效的网址（需包含 http:// 或 https://）",
  );
  assert.equal(
    describeControlValidity(
      fakeControl({
        type: "number",
        min: "0",
        max: "65535",
        validity: { ...fakeControl().validity, valid: false, rangeOverflow: true },
      }),
      "最大传输单元",
    ),
    "请输入 0–65535 之间的数值",
  );
  assert.equal(
    describeControlValidity(
      fakeControl({
        type: "number",
        step: "1",
        validity: { ...fakeControl().validity, valid: false, stepMismatch: true },
      }),
    ),
    "请输入整数",
  );
  assert.equal(
    describeControlValidity(
      fakeControl({
        validationMessage: "自定义校验失败",
        validity: { ...fakeControl().validity, valid: false, customError: true },
      }),
    ),
    "自定义校验失败",
  );
});

test("validateControl skips disabled and hidden controls and flags whitespace-only required inputs", () => {
  assert.equal(
    validateControl(
      fakeControl({
        disabled: true,
        required: true,
        validity: { ...fakeControl().validity, valid: false, valueMissing: true },
      }),
      "域名",
    ),
    null,
  );
  assert.equal(
    validateControl(
      fakeControl({
        type: "hidden",
        required: true,
        validity: { ...fakeControl().validity, valid: false, valueMissing: true },
      }),
    ),
    null,
  );
  assert.equal(
    validateControl(fakeControl({ required: true, value: "   " }), "域名"),
    "请填写域名",
  );
});

test("describeControlValidity supports English locale", () => {
  assert.equal(
    describeControlValidity(
      fakeControl({
        required: true,
        validity: { ...fakeControl().validity, valid: false, valueMissing: true },
      }),
      "Controller URL",
      "en-US",
    ),
    "Please enter Controller URL",
  );
  assert.equal(
    describeControlValidity(
      fakeControl({
        type: "url",
        validity: { ...fakeControl().validity, valid: false, typeMismatch: true },
      }),
      "Controller URL",
      "en-US",
    ),
    "Please enter a valid URL starting with http:// or https://",
  );
  assert.equal(
    validateControl(
      fakeControl({
        type: "number",
        min: "1",
        max: "65535",
        validity: { ...fakeControl().validity, valid: false, rangeUnderflow: true },
      }),
      "Port",
      "en-US",
    ),
    "Please enter a value between 1 and 65535",
  );
});

test("mergeDescribedBy deduplicates and omits empty tokens", () => {
  assert.equal(mergeDescribedBy(undefined, "hint-1", "err-1 hint-1"), "hint-1 err-1");
  assert.equal(mergeDescribedBy(undefined, ""), undefined);
});
