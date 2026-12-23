import assert from "node:assert/strict";
import test from "node:test";
import { hasTranslation, translate } from "../../apps/web/src/i18n/messages.ts";
import {
  canStartRollback,
  canStartUpdate,
  formatReleaseSummary,
  isOperationRunning,
  isRestartPending,
  localizedCodeMessage,
  shouldEnterRestartRecovery,
  stageProgressPercent,
  waitForHealthyRestart,
} from "../../apps/web/src/views/settings/system-update-helpers.ts";

test("operation state guards compute update and rollback eligibility accurately", () => {
  assert.equal(
    isOperationRunning({
      action: "update",
      status: "running",
      stage: "downloading",
      currentVersion: "v0.1.0",
      needsRestart: false,
    }),
    true,
  );
  assert.equal(
    isRestartPending({
      action: "update",
      status: "succeeded",
      stage: "restart-pending",
      currentVersion: "v0.1.0",
      needsRestart: true,
    }),
    true,
  );

  assert.equal(
    canStartUpdate({ hasUpdate: true, checkSucceeded: true, updateSupported: true }, null),
    true,
  );
  assert.equal(
    canStartUpdate({ hasUpdate: true, checkSucceeded: true, updateSupported: false }, null),
    false,
  );
  assert.equal(
    canStartUpdate(
      { hasUpdate: false, checkSucceeded: true, updateSupported: true },
      {
        action: "update",
        status: "failed",
        stage: "downloading",
        currentVersion: "v0.1.0",
        needsRestart: false,
        error: { code: "SYSTEM_UPDATE_FAILED", message: "network" },
      },
    ),
    true,
  );
  assert.equal(
    canStartUpdate(
      { hasUpdate: true, checkSucceeded: true, updateSupported: true },
      {
        action: "update",
        status: "succeeded",
        stage: "restart-pending",
        currentVersion: "v0.1.0",
        needsRestart: true,
      },
    ),
    false,
  );

  assert.equal(canStartRollback({ updateSupported: true }, null, 2), true);
  assert.equal(canStartRollback({ updateSupported: true }, null, 0), false);
  assert.equal(
    canStartRollback(
      { updateSupported: true },
      {
        action: "update",
        status: "running",
        stage: "downloading",
        currentVersion: "v0.1.0",
        needsRestart: false,
      },
      2,
    ),
    false,
  );
});

test("stageProgressPercent and formatReleaseSummary map stages and text cleanly", () => {
  assert.equal(stageProgressPercent(null), 0);
  assert.equal(
    stageProgressPercent({
      action: "update",
      status: "running",
      stage: "checking",
      currentVersion: "v0.1.0",
      needsRestart: false,
    }),
    12,
  );
  assert.equal(
    stageProgressPercent({
      action: "update",
      status: "running",
      stage: "downloading",
      currentVersion: "v0.1.0",
      needsRestart: false,
      progress: { downloadedBytes: 50, totalBytes: 100, percent: 50 },
    }),
    50,
  );
  assert.equal(
    stageProgressPercent({
      action: "update",
      status: "running",
      stage: "verifying",
      currentVersion: "v0.1.0",
      needsRestart: false,
    }),
    88,
  );
  assert.equal(
    stageProgressPercent({
      action: "update",
      status: "running",
      stage: "installing",
      currentVersion: "v0.1.0",
      needsRestart: false,
    }),
    95,
  );
  assert.equal(
    stageProgressPercent({
      action: "update",
      status: "succeeded",
      stage: "restart-pending",
      currentVersion: "v0.1.0",
      needsRestart: true,
    }),
    100,
  );

  assert.equal(formatReleaseSummary("  hello world  "), "hello world");
  assert.equal(formatReleaseSummary("abcdefghij", 5), "abcde…");
});

test("waitForHealthyRestart polls until healthy, updates SW, and reloads", async () => {
  let checks = 0;
  let swUpdated = false;
  let reloaded = 0;

  const healthy = await waitForHealthyRestart({
    fetchHealth: async () => {
      checks += 1;
      if (checks === 1) throw new Error("ECONNREFUSED");
      return checks >= 3;
    },
    updateServiceWorker: async () => {
      swUpdated = true;
    },
    reload: () => {
      reloaded += 1;
    },
    sleep: async () => {},
    maxAttempts: 5,
    intervalMs: 1,
  });

  assert.equal(healthy, true);
  assert.equal(checks, 3);
  assert.equal(swUpdated, true);
  assert.equal(reloaded, 1);
});

test("waitForHealthyRestart verifies expected version before reload and invokes onTimeout without reload", async () => {
  let infoChecks = 0;
  let swUpdated = false;
  let reloaded = 0;
  let timedOut = false;

  const healthy = await waitForHealthyRestart({
    expectedVersion: "v0.2.0",
    fetchHealth: async () => true,
    fetchInfo: async () => {
      infoChecks += 1;
      return { version: infoChecks >= 3 ? "v0.2.0" : "v0.1.0" };
    },
    updateServiceWorker: async () => {
      swUpdated = true;
    },
    reload: () => {
      reloaded += 1;
    },
    onTimeout: () => {
      timedOut = true;
    },
    sleep: async () => {},
    maxAttempts: 5,
    intervalMs: 1,
  });

  assert.equal(healthy, true);
  assert.equal(infoChecks, 3);
  assert.equal(swUpdated, true);
  assert.equal(reloaded, 1);
  assert.equal(timedOut, false);

  let reloadedOnTimeout = 0;
  let timedOutCalled = false;
  const expired = await waitForHealthyRestart({
    expectedVersion: "v0.2.0",
    fetchHealth: async () => true,
    fetchInfo: async () => ({ version: "v0.1.0" }),
    reload: () => {
      reloadedOnTimeout += 1;
    },
    onTimeout: () => {
      timedOutCalled = true;
    },
    sleep: async () => {},
    maxAttempts: 2,
    intervalMs: 1,
  });

  assert.equal(expired, false);
  assert.equal(timedOutCalled, true);
  assert.equal(reloadedOnTimeout, 0);
});

test("shouldEnterRestartRecovery rejects explicit HTTP errors and accepts transport drops", () => {
  assert.equal(shouldEnterRestartRecovery({ status: 400 }), false);
  assert.equal(shouldEnterRestartRecovery({ status: 409 }), false);
  assert.equal(shouldEnterRestartRecovery({ status: 500 }), false);
  assert.equal(shouldEnterRestartRecovery(new TypeError("Failed to fetch")), true);
  assert.equal(shouldEnterRestartRecovery(new Error("ECONNRESET")), true);
  assert.equal(shouldEnterRestartRecovery(null), true);
});

test("waitForHealthyRestart enforces per-probe timeout, total deadline, and abort cancellation", async () => {
  // 1. Hanging health fetch is aborted by per-probe timeout so loop finishes and triggers onTimeout.
  let abortedSignals = 0;
  let timeoutFired = 0;
  let reloadCount = 0;
  const timedOutProbe = await waitForHealthyRestart({
    fetchHealth: (probeSignal) =>
      new Promise((_resolve, reject) => {
        probeSignal?.addEventListener("abort", () => {
          abortedSignals += 1;
          reject(new Error("probe timed out"));
        });
      }),
    reload: () => {
      reloadCount += 1;
    },
    onTimeout: () => {
      timeoutFired += 1;
    },
    sleep: async () => {},
    maxAttempts: 2,
    probeTimeoutMs: 15,
    totalTimeoutMs: 500,
    intervalMs: 5,
  });
  assert.equal(timedOutProbe, false);
  assert.equal(abortedSignals, 2);
  assert.equal(timeoutFired, 1);
  assert.equal(reloadCount, 0);

  // 2. Total deadline terminates polling early without exhausting maxAttempts.
  let clock = 0;
  let attemptsBeforeDeadline = 0;
  let deadlineTimeout = 0;
  const deadlineReached = await waitForHealthyRestart({
    fetchHealth: async () => {
      attemptsBeforeDeadline += 1;
      clock += 600;
      return false;
    },
    reload: () => {},
    onTimeout: () => {
      deadlineTimeout += 1;
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    maxAttempts: 12,
    intervalMs: 500,
    totalTimeoutMs: 1000,
  });
  assert.equal(deadlineReached, false);
  assert.equal(attemptsBeforeDeadline, 1);
  assert.equal(deadlineTimeout, 1);

  // 3. Parent AbortController cancellation stops immediately without firing onTimeout or reload.
  const controller = new AbortController();
  let abortTimeoutCalls = 0;
  let abortReloadCalls = 0;
  const abortedResult = await waitForHealthyRestart({
    signal: controller.signal,
    fetchHealth: async () => {
      controller.abort();
      return true;
    },
    reload: () => {
      abortReloadCalls += 1;
    },
    onTimeout: () => {
      abortTimeoutCalls += 1;
    },
    sleep: async () => {},
  });
  assert.equal(abortedResult, false);
  assert.equal(abortTimeoutCalls, 0);
  assert.equal(abortReloadCalls, 0);
});

test("an unconfirmed restart is submitted once and still verifies the version", async () => {
  const events = [];
  let resolvePost;
  const pending = new Promise((resolve) => {
    resolvePost = resolve;
  });
  const result = await waitForHealthyRestart({
    submitRestart: (signal) => {
      events.push("submit");
      signal.addEventListener("abort", () => events.push("abort"));
      return pending;
    },
    submitTimeoutMs: 10,
    onUnconfirmed: () => events.push("unconfirmed"),
    fetchHealth: async () => true,
    expectedVersion: "v0.2.0",
    fetchInfo: async () => {
      events.push("verify");
      return { version: "v0.2.0" };
    },
    reload: () => events.push("reload"),
  });
  resolvePost();
  await pending;
  assert.equal(result, true);
  assert.deepEqual(events, ["submit", "abort", "unconfirmed", "verify", "reload"]);
});

test("an explicit restart rejection never starts recovery", async () => {
  const rejection = Object.assign(new Error("manual restart required"), { status: 400 });
  await assert.rejects(
    waitForHealthyRestart({
      submitRestart: async () => {
        throw rejection;
      },
      onUnconfirmed: assert.fail,
      fetchHealth: assert.fail,
      reload: assert.fail,
    }),
    rejection,
  );
});

test("the restart deadline includes submission and countdown", async () => {
  let elapsed = 0;
  const ticks = [];
  let timeouts = 0;
  const result = await waitForHealthyRestart({
    submitRestart: async () => {
      elapsed += 1500;
    },
    countdownSeconds: 8,
    onCountdown: (seconds) => ticks.push(seconds),
    now: () => elapsed,
    sleep: async (ms) => {
      elapsed += ms;
    },
    totalTimeoutMs: 4000,
    fetchHealth: assert.fail,
    onTimeout: () => timeouts++,
    reload: assert.fail,
  });
  assert.equal(result, false);
  assert.equal(elapsed, 4000);
  assert.equal(timeouts, 1);
  assert.deepEqual(ticks, [3, 2, 1, 0]);
});

test("a stalled service worker cannot delay reload past the restart budget", async () => {
  let workerSignal;
  let reloads = 0;
  const result = await waitForHealthyRestart({
    totalTimeoutMs: 50,
    fetchHealth: async () => true,
    expectedVersion: "v0.2.0",
    fetchInfo: async () => ({ version: "v0.2.0" }),
    updateServiceWorker: (signal) => {
      workerSignal = signal;
      return new Promise(() => {});
    },
    reload: () => reloads++,
    onTimeout: assert.fail,
  });
  assert.equal(workerSignal.aborted, true);
  assert.equal(result, true);
  assert.equal(reloads, 1);
});

test("closing the dialog cancels observation during any restart step", async () => {
  for (const step of ["submitRestart", "fetchHealth", "fetchInfo", "updateServiceWorker"]) {
    const controller = new AbortController();
    const result = await waitForHealthyRestart({
      signal: controller.signal,
      fetchHealth: async () => true,
      expectedVersion: "v0.2.0",
      fetchInfo: async () => ({ version: "v0.2.0" }),
      [step]: (signal) => {
        controller.abort();
        assert.equal(signal.aborted, true);
        return new Promise(() => {});
      },
      onTimeout: assert.fail,
      onUnconfirmed: assert.fail,
      reload: assert.fail,
    });
    assert.equal(result, false, step);
    assert.equal(controller.signal.aborted, true, step);
  }
});

test("hasTranslation and translate safely handle registered and unregistered keys", () => {
  assert.equal(hasTranslation("systemUpdate.code.UPDATE_CHECKSUM_MISMATCH"), true);
  assert.equal(hasTranslation("systemUpdate.code.UNREGISTERED_ERROR_CODE"), false);

  // Calling translate with an unregistered dynamic key must not crash or return undefined.
  assert.equal(
    translate("en-US", "systemUpdate.code.UNREGISTERED_ERROR_CODE", { asset: "foo.tar.gz" }),
    "systemUpdate.code.UNREGISTERED_ERROR_CODE",
  );
});

test("localizedCodeMessage distinguishes checksum failures from network check failures and preserves unknown-code fallbacks", () => {
  const zhT = (key, vars) => translate("zh-CN", key, vars);
  const enT = (key, vars) => translate("en-US", key, vars);

  const zhChecksum = localizedCodeMessage(
    "UPDATE_CHECKSUM_MISMATCH",
    { asset: "hoprism_0.2.0_linux_amd64.tar.gz" },
    undefined,
    undefined,
    "zh-CN",
    zhT,
  );
  assert.match(zhChecksum, /SHA-256 校验和不匹配/);
  assert.doesNotMatch(zhChecksum, /代理/);

  const enChecksum = localizedCodeMessage(
    "UPDATE_CHECKSUM_MISMATCH",
    { asset: "hoprism_0.2.0_linux_amd64.tar.gz" },
    undefined,
    undefined,
    "en-US",
    enT,
  );
  assert.match(enChecksum, /failed SHA-256 verification/i);
  assert.doesNotMatch(enChecksum, /proxy/i);

  const zhNetwork = localizedCodeMessage(
    "CHECK_UNREACHABLE",
    undefined,
    undefined,
    undefined,
    "zh-CN",
    zhT,
  );
  assert.match(zhNetwork, /网络或代理/);

  // Unregistered code without params must keep localized backend explanation.
  assert.equal(
    localizedCodeMessage(
      "UNREGISTERED_FUTURE_CODE",
      undefined,
      "服务端特定中文说明",
      "Specific server English explanation.",
      "en-US",
      enT,
    ),
    "Specific server English explanation.",
  );
  assert.equal(
    localizedCodeMessage(
      "UNREGISTERED_FUTURE_CODE",
      { file: "pkg.tar.gz" },
      "处理 {file} 失败",
      "Failed handling {file}.",
      "zh-CN",
      zhT,
    ),
    "处理 pkg.tar.gz 失败",
  );
  assert.equal(
    localizedCodeMessage(
      "UNREGISTERED_FUTURE_CODE",
      { unused: "x" },
      undefined,
      undefined,
      "en-US",
      enT,
    ),
    undefined,
  );
});
