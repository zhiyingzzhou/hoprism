// Playwright reconnects Chromium pages before their service workers. Hold the real
// session request until the worker can also fetch uncached route scripts and styles.
export async function reconnectPwa(page) {
  const online = Promise.withResolvers();
  const session = "**/api/auth/session";
  const resume = async (route) => {
    await online.promise;
    await route.fallback();
  };
  await page.route(session, resume);
  try {
    await page.context().setOffline(false);
  } finally {
    online.resolve();
    await page.unroute(session, resume);
  }
}
