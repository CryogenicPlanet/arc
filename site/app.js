(() => {
  // Interactive Settings -> ArcMod preview controls
  const sidebarToggle = document.getElementById("toggle-sidebar-marker");
  const sidebarMarker = document.getElementById("preview-sidebar-marker");
  const badgeToggle = document.getElementById("toggle-icon-badge");
  const brandIcon = document.getElementById("brand-icon");
  const littleArcToggle = document.getElementById("toggle-little-arc");
  const littleArcPill = document.getElementById("preview-little-arc-pill");

  sidebarToggle?.addEventListener("change", () => {
    sidebarMarker?.classList.toggle("is-hidden", !sidebarToggle.checked);
  });

  badgeToggle?.addEventListener("change", () => {
    brandIcon?.classList.toggle("badge-hidden", !badgeToggle.checked);
  });

  littleArcToggle?.addEventListener("change", () => {
    if (littleArcPill) {
      littleArcPill.textContent = littleArcToggle.checked ? "1 Little Arc" : "Arc default";
    }
  });

  // Copy buttons
  for (const button of document.querySelectorAll("[data-copy-target]")) {
    button.addEventListener("click", async () => {
      const targetId = button.getAttribute("data-copy-target");
      const target = targetId ? document.getElementById(targetId) : null;
      if (!target) return;
      const text = target.textContent?.trim() ?? "";
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        const original = button.textContent;
        button.textContent = "Copied";
        button.classList.add("is-copied");
        window.setTimeout(() => {
          button.textContent = original;
          button.classList.remove("is-copied");
        }, 1600);
      } catch {
        // Fallback selection if clipboard API is unavailable
        const range = document.createRange();
        range.selectNodeContents(target);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    });
  }

  // Progressively refresh release version & DMG size from GitHub Releases API
  const formatMB = (bytes) => `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  const refreshLatestRelease = async () => {
    try {
      const response = await fetch("https://api.github.com/repos/CryogenicPlanet/arc/releases/latest", {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) return;
      const release = await response.json();
      if (!release || typeof release.tag_name !== "string") return;

      const versionEl = document.getElementById("release-version");
      const hashVersionEl = document.getElementById("hash-version");
      const releaseLink = document.getElementById("release-link");
      const downloadMeta = document.getElementById("download-meta");
      const shaEl = document.getElementById("dmg-sha256");

      if (versionEl) versionEl.textContent = release.tag_name;
      if (hashVersionEl) hashVersionEl.textContent = release.tag_name;
      if (releaseLink && typeof release.html_url === "string") {
        releaseLink.setAttribute("href", release.html_url);
      }

      const assets = Array.isArray(release.assets) ? release.assets : [];
      const dmg = assets.find((a) => typeof a?.name === "string" && a.name.endsWith(".dmg"));
      if (dmg && typeof dmg.size === "number" && downloadMeta) {
        downloadMeta.textContent = `DMG · ${formatMB(dmg.size)}`;
      }
      if (dmg && typeof dmg.digest === "string" && dmg.digest.startsWith("sha256:") && shaEl) {
        shaEl.textContent = dmg.digest.slice("sha256:".length);
      }
    } catch {
      // Keep embedded release metadata when offline or rate-limited
    }
  };

  void refreshLatestRelease();
})();
