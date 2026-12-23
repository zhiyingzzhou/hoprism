{
  const root = document.documentElement;
  let theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  let skin = "classic";
  try {
    const saved = localStorage.getItem("hoprism.shellTheme");
    if (saved === "dark" || saved === "light") theme = saved;
    if (localStorage.getItem("hoprism.shellSkin") === "flow") skin = "flow";
    const savedLang = localStorage.getItem("hoprism.shellLanguage");
    if (savedLang === "en-US" || savedLang === "zh-CN") {
      root.lang = savedLang;
    } else if (
      typeof navigator !== "undefined" &&
      typeof navigator.language === "string" &&
      navigator.language.toLowerCase().startsWith("en")
    ) {
      root.lang = "en-US";
    }
    if (
      (localStorage.getItem("hoprism.shellRail") ??
        localStorage.getItem("hoprism.navCollapsed")) === "true"
    )
      root.dataset.shellRail = "compact";
    if (localStorage.getItem("hoprism.trafficCardCollapsed") === "true")
      root.dataset.shellTraffic = "collapsed";
    const custom = JSON.parse(localStorage.getItem("hoprism.shellPersonalization") || "null");
    if (custom) {
      if (["sans", "serif", "mono", "custom"].includes(custom.font))
        root.dataset.font = custom.font;
      if (
        custom.font === "custom" &&
        typeof custom.family === "string" &&
        CSS.supports("font-family", custom.family)
      ) {
        root.style.setProperty("--font-sans-custom", custom.family);
      }
      const variables = { ...custom.variables, ...custom.byTheme?.[theme] };
      if (!custom.byTheme) {
        delete variables["--primary-text"];
        delete variables["--highlight-text"];
      }
      for (const [token, color] of Object.entries(variables)) {
        // Old caches only carry a single text color. Use the skin default until
        // React derives both readable variants from the saved preference.
        if (
          /^--(?:(?:card|muted|popover|sidebar|secondary|accent|sidebar-accent)-)?foreground$/.test(
            token,
          ) &&
          !custom.byTheme?.[theme]?.[token]
        )
          continue;
        if (/^--[a-z-]+$/.test(token) && /^#(?:[\da-f]{6}|fff|111|000)$/i.test(color))
          root.style.setProperty(token, color);
      }
    }
  } catch {}
  root.dataset.skin = skin;
  root.dataset.theme = theme;
  const chrome = skin === "classic" ? ["#f3f4f7", "#0b0c0f"] : ["#f8f9fa", "#0b0d11"];
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = chrome[theme === "dark" ? 1 : 0];
}

{
  const key = "hoprism.deviceCss";
  const bypassed = new URLSearchParams(location.search).get("safe-style") === "1";
  const empty = { text: "", enabled: false };
  const listeners = new Set();
  let current = empty;
  let sheet;

  function read() {
    try {
      const stored = JSON.parse(localStorage.getItem(key));
      if (stored && typeof stored.text === "string" && stored.text && stored.text.length <= 65536)
        return { text: stored.text, enabled: stored.enabled === true };
    } catch {}
    return empty;
  }

  function apply(next) {
    if (next.text === current.text && next.enabled === current.enabled) return;
    const css = next.enabled && !bypassed ? next.text : "";
    if (css || sheet) {
      try {
        if (!sheet) {
          const customSheet = new CSSStyleSheet();
          customSheet.replaceSync(css);
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, customSheet];
          sheet = customSheet;
        } else sheet.replaceSync(css);
      } catch {
        if (!sheet) {
          const style = document.createElement("style");
          document.head.appendChild(style);
          sheet = {
            replaceSync(text) {
              style.textContent = text;
            },
          };
        }
        sheet.replaceSync(css);
      }
    }
    current = next;
    for (const listener of listeners) listener();
  }

  function write(change, expectedText) {
    const previous = read();
    if (expectedText !== undefined && previous.text !== expectedText) throw Error("conflict");
    const next = { ...previous, ...change };
    if (next.text.length > 65536) throw Error("tooLong");
    try {
      if (next.text.trim()) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
    } catch {
      throw Error("storage");
    }
    apply(next.text.trim() ? next : empty);
  }

  window.hoprismDeviceCss = {
    bypassed,
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    write,
  };
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) apply(read());
  });
  apply(read());
}
