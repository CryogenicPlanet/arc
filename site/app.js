// arc.cryo.wtf — progressive enhancement only. The page works without this file.
(() => {
  "use strict";
  document.documentElement.classList.add("js");

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const store = {
    get(key) {
      try { return window.localStorage.getItem(key); } catch { return null; }
    },
    set(key, value) {
      try { window.localStorage.setItem(key, value); } catch { /* storage unavailable */ }
    },
  };

  // ── Toast ───────────────────────────────────────────────
  const toastEl = $("#toast");
  let toastTimer = 0;
  const toast = (message) => {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add("is-on");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove("is-on"), 1800);
  };

  // ── Clipboard ───────────────────────────────────────────
  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const selectNode = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  for (const button of $$("[data-copy-target]")) {
    button.addEventListener("click", async () => {
      const target = document.getElementById(button.dataset.copyTarget ?? "");
      const text = target?.textContent?.trim() ?? "";
      if (!target || !text) return;
      if (await copyText(text)) {
        const label = button.textContent;
        button.textContent = "Copied";
        button.classList.add("is-copied");
        window.setTimeout(() => {
          button.textContent = label;
          button.classList.remove("is-copied");
        }, 1600);
      } else {
        selectNode(target);
        toast("Selected — press ⌘C to copy");
      }
    });
  }

  // ── Spaces ──────────────────────────────────────────────
  const SPACES = [
    { id: "cobalt", name: "Cobalt", glyph: "◆" },
    { id: "apricot", name: "Apricot", glyph: "●" },
    { id: "sage", name: "Sage", glyph: "❦" },
    { id: "dusk", name: "Dusk", glyph: "☾" },
    { id: "lilac", name: "Lilac", glyph: "✿" },
  ];
  const root = document.documentElement;
  const spaceName = $("#sb-space-name");
  const spaceGlyph = $("#sb-space-glyph");
  const radioGroups = [$(".space-dots"), $(".picker")].filter(Boolean);

  const setSpace = (id, { focus = false, save = true } = {}) => {
    const space = SPACES.find((s) => s.id === id) ?? SPACES[0];
    root.dataset.space = space.id;
    if (spaceName) spaceName.textContent = space.name;
    if (spaceGlyph) spaceGlyph.textContent = space.glyph;
    for (const group of radioGroups) {
      for (const radio of $$("[role=radio]", group)) {
        const on = radio.dataset.space === space.id;
        radio.setAttribute("aria-checked", String(on));
        radio.tabIndex = on ? 0 : -1;
        if (on && focus && group.contains(document.activeElement)) radio.focus();
      }
    }
    if (save) store.set("arcmod.space", space.id);
  };

  const stepSpace = (delta) => {
    const index = SPACES.findIndex((s) => s.id === root.dataset.space);
    const next = SPACES[(index + delta + SPACES.length) % SPACES.length];
    setSpace(next.id, { focus: true });
  };

  for (const group of radioGroups) {
    group.addEventListener("click", (event) => {
      const radio = event.target instanceof Element ? event.target.closest("[role=radio]") : null;
      if (radio?.dataset.space) setSpace(radio.dataset.space);
    });
    group.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); stepSpace(1); }
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); stepSpace(-1); }
    });
  }

  // Arc switches Spaces with ⌃1…⌃5.
  document.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.metaKey || event.altKey) return;
    const n = Number.parseInt(event.key, 10);
    if (n >= 1 && n <= SPACES.length) {
      event.preventDefault();
      setSpace(SPACES[n - 1].id);
    }
  });

  setSpace(store.get("arcmod.space") ?? "cobalt", { save: false });

  // ── Sidebar tabs ────────────────────────────────────────
  const tabs = $$(".sb-tab");
  const urlText = $("#sb-url-text");
  const agentLog = $("#ag-log");

  $$("li", agentLog ?? document.createElement("ol")).forEach((li, i) => li.style.setProperty("--i", String(i)));

  const playAgentLog = () => {
    if (!agentLog) return;
    if (reduceMotion || agentLog.dataset.played === "1") {
      agentLog.classList.add("is-done");
      return;
    }
    agentLog.classList.remove("is-playing");
    void agentLog.offsetWidth; // restart animation
    agentLog.classList.add("is-playing");
    agentLog.dataset.played = "1";
  };

  const selectTab = (tab, { focus = false } = {}) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls") ?? "");
      if (panel) panel.hidden = !on;
    }
    if (urlText && tab.dataset.url) urlText.textContent = tab.dataset.url;
    if (tab.dataset.view === "agent") playAgentLog();
    if (focus) tab.focus();
  };

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", (event) => {
      const delta = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
      if (!delta) return;
      event.preventDefault();
      selectTab(tabs[(i + delta + tabs.length) % tabs.length], { focus: true });
    });
  });

  // ── Settings → ArcMod ───────────────────────────────────
  const bind = (id, apply) => {
    const input = document.getElementById(id);
    if (!(input instanceof HTMLInputElement)) return;
    input.addEventListener("change", () => apply(input.checked));
    apply(input.checked);
  };

  bind("opt-marker", (on) => $("#mod-marker")?.classList.toggle("is-off", !on));
  bind("opt-badge", (on) => {
    $("#brand-icon")?.classList.toggle("badge-off", !on);
    $("#set-app-icon")?.classList.toggle("badge-off", !on);
  });
  bind("opt-little", (on) => {
    const note = $("#opt-little-note");
    if (note) note.textContent = on ? "Links reuse the open Little Arc" : "Arc's behavior: a new Little Arc per link";
  });
  bind("opt-agent", (on) => {
    const note = $("#opt-agent-note");
    if (note) note.textContent = on ? "Coding agents can open background browsers" : "open_session refuses";
    $("#view-agent")?.classList.toggle("agent-off", !on);
    const off = $("#ag-off");
    if (off) off.hidden = on;
  });

  const appName = $("#app-name");
  const kcApp = $("#kc-app");
  if (appName instanceof HTMLInputElement) {
    appName.addEventListener("input", () => {
      const name = appName.value.trim() || "ArcMod";
      if (kcApp) kcApp.textContent = name;
    });
  }

  // ── Command bar ─────────────────────────────────────────
  const cmdOpen = $("#cmd-open");
  const cmdbar = $("#cmdbar");
  const cmdInput = $("#cmd-input");
  const cmdEmpty = $("#cmd-empty");
  const cmdItems = $$("#cmd-list [role=option]");
  let cmdIndex = 0;

  const visibleItems = () => cmdItems.filter((li) => !li.hidden);

  const highlight = (index) => {
    const items = visibleItems();
    cmdIndex = items.length ? (index + items.length) % items.length : 0;
    cmdItems.forEach((li) => li.setAttribute("aria-selected", "false"));
    const active = items[cmdIndex];
    if (active) {
      active.setAttribute("aria-selected", "true");
      active.id = active.id || `cmd-opt-${cmdItems.indexOf(active)}`;
      cmdInput?.setAttribute("aria-activedescendant", active.id);
    } else {
      cmdInput?.removeAttribute("aria-activedescendant");
    }
  };

  const filter = () => {
    const q = (cmdInput instanceof HTMLInputElement ? cmdInput.value : "").trim().toLowerCase();
    for (const li of cmdItems) {
      const haystack = `${li.textContent ?? ""} ${li.dataset.keywords ?? ""}`.toLowerCase();
      li.hidden = q !== "" && !q.split(/\s+/).every((word) => haystack.includes(word));
    }
    if (cmdEmpty) cmdEmpty.hidden = visibleItems().length > 0;
    highlight(0);
  };

  const openCmd = () => {
    if (!cmdbar || !(cmdInput instanceof HTMLInputElement)) return;
    cmdbar.hidden = false;
    cmdOpen?.setAttribute("aria-expanded", "true");
    cmdInput.value = "";
    filter();
    cmdInput.focus({ preventScroll: true });
  };

  const closeCmd = ({ restoreFocus = true } = {}) => {
    if (!cmdbar || cmdbar.hidden) return;
    cmdbar.hidden = true;
    cmdOpen?.setAttribute("aria-expanded", "false");
    if (restoreFocus) cmdOpen?.focus({ preventScroll: true });
  };

  const run = async (li) => {
    const cmd = li.dataset.cmd;
    closeCmd();
    if (cmd === "download") {
      window.location.href = "/download";
    } else if (cmd === "copy-install") {
      const text = $("#install-cmd")?.textContent?.trim() ?? "";
      toast((await copyText(text)) ? "Copied the install command" : text);
    } else if (cmd === "copy-xattr") {
      const text = $("#xattr-cmd")?.textContent?.trim() ?? "";
      toast((await copyText(text)) ? "Copied the quarantine command" : text);
    } else if (cmd === "open" && li.dataset.href) {
      window.open(li.dataset.href, "_blank", "noopener");
    } else if (cmd === "space") {
      stepSpace(1);
    }
  };

  cmdOpen?.addEventListener("click", openCmd);
  cmdInput?.addEventListener("input", filter);
  cmdInput?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") { event.preventDefault(); highlight(cmdIndex + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); highlight(cmdIndex - 1); }
    else if (event.key === "Enter") {
      event.preventDefault();
      const active = visibleItems()[cmdIndex];
      if (active) void run(active);
    } else if (event.key === "Escape") { event.preventDefault(); closeCmd(); }
  });
  for (const li of cmdItems) {
    li.addEventListener("mousemove", () => {
      const i = visibleItems().indexOf(li);
      if (i !== cmdIndex) highlight(i);
    });
    li.addEventListener("click", () => void run(li));
  }
  cmdbar?.addEventListener("mousedown", (event) => {
    if (event.target === cmdbar) closeCmd({ restoreFocus: false });
  });
  document.addEventListener("focusin", (event) => {
    if (cmdbar && !cmdbar.hidden && event.target instanceof Node && !cmdbar.contains(event.target)) {
      closeCmd({ restoreFocus: false });
    }
  });

  // ── Live release metadata from GitHub ───────────────────
  const formatMB = (bytes) => `${Math.round(bytes / (1024 * 1024))} MB`;
  const setAll = (key, apply) => $$(`[data-release="${key}"]`).forEach(apply);

  const refreshLatestRelease = async () => {
    try {
      const response = await fetch("https://api.github.com/repos/CryogenicPlanet/arc/releases/latest", {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) return;
      const release = await response.json();
      if (!release || typeof release.tag_name !== "string") return;

      setAll("tag", (el) => { el.textContent = release.tag_name; });
      if (typeof release.html_url === "string" && release.html_url.startsWith("https://github.com/")) {
        setAll("url", (el) => el.setAttribute("href", release.html_url));
      }

      const assets = Array.isArray(release.assets) ? release.assets : [];
      const dmg = assets.find((a) => typeof a?.name === "string" && a.name.endsWith(".dmg"));
      if (dmg && typeof dmg.size === "number" && dmg.size > 0) {
        setAll("size", (el) => { el.textContent = formatMB(dmg.size); });
      }
      if (dmg && typeof dmg.digest === "string" && /^sha256:[0-9a-f]{64}$/.test(dmg.digest)) {
        setAll("sha", (el) => { el.textContent = dmg.digest.slice("sha256:".length); });
      }
    } catch {
      // Keep the embedded release metadata when offline or rate-limited.
    }
  };

  void refreshLatestRelease();
})();
