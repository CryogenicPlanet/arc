// Session identity is deliberately independent of the selected Arc window or Space.
export const agentSlugPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const validateAgentSlug = (slug: string): string => {
  if (slug.length > 32 || !agentSlugPattern.test(slug)) {
    throw new Error("agent slug must be 1-32 lowercase letters/digits with internal hyphens, starting with a letter");
  }
  return slug;
};

export interface SessionIdentity {
  readonly appName: string;
  readonly bundleId: string;
  readonly displayName: string;
  readonly agent: string | undefined;
}

// A build someone tries next to their everyday ArcMod. It can hold real sessions: its own data folder, and the Keychain.
export const previewIdentity: SessionIdentity = {
  appName: "ArcModPreview",
  bundleId: "company.thebrowser.Browser.mod.preview",
  displayName: "ArcModPreview",
  agent: undefined,
};

export const sessionIdentity = (validation = false, agent?: string): SessionIdentity => {
  if (validation && agent !== undefined) throw new Error("--validation and --agent cannot be combined");
  if (agent !== undefined) {
    validateAgentSlug(agent);
    return {
      appName: `ArcModAgent-${agent}`,
      bundleId: `company.thebrowser.Browser.mod.agent.${agent}`,
      displayName: `Arc Mod · ${agent}`,
      agent,
    };
  }
  return {
    appName: validation ? "ArcModValidation" : "ArcMod",
    bundleId: validation ? "company.thebrowser.Browser.mod.validation" : "company.thebrowser.Browser.mod",
    // macOS shows a localized name (ArcMod menu → Rename App…) only when this matches the bundle's folder name.
    displayName: validation ? "Arc Mod Test" : "ArcMod",
    agent: undefined,
  };
};

// The build with this bundle id.
export const identityOf = (bundleId: string): SessionIdentity | undefined => {
  const slug = bundleId.startsWith("company.thebrowser.Browser.mod.agent.") ? bundleId.slice("company.thebrowser.Browser.mod.agent.".length) : undefined;
  if (slug !== undefined) return agentSlugPattern.test(slug) && slug.length <= 32 ? sessionIdentity(false, slug) : undefined;
  return [sessionIdentity(), sessionIdentity(true), previewIdentity].find((identity) => identity.bundleId === bundleId);
};

export interface BuildOptions {
  readonly source: string;
  readonly session: SessionIdentity;
  // An ArcCore.framework to use instead of the source app's own engine (e.g. one built from Chromium).
  readonly engine?: string;
  // Leave the build staged (tools/build-paths.ts) instead of replacing the app; tools/update.ts swaps it later.
  readonly stageOnly?: true;
  // Keep the everyday ArcMod in build/ (launched with tools/run-mod.sh --debug) instead of installing it.
  readonly debug?: true;
  // Build the everyday ArcMod with an engine that hasn't passed the live tests (tools/live/run.ts).
  readonly untested?: true;
  // Build a clean distributable bundle (staged only, no local repo path or local rename preference).
  readonly dist?: true;
  // Override the stamped ArcModVersion (e.g. v0.1.0 for release DMGs).
  readonly version?: string;
  // The checkout that updates this ArcMod, when it's built from a temporary one (tools/release-build.ts).
  readonly repository?: string;
}

export const parseBuildOptions = (args: readonly string[], releaseTag = ""): BuildOptions => {
  let source = "/Applications/Arc.app";
  let validation = false;
  let preview = false;
  let agent: string | undefined;
  let engine: string | undefined;
  let stageOnly = false;
  let debug = false;
  let dist = false;
  let untested = false;
  let version: string | undefined;
  let repository: string | undefined;
  const seen = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]!;
    if (!["--source", "--validation", "--preview", "--agent", "--engine", "--stage-only", "--debug", "--dist", "--untested", "--version", "--repository"].includes(flag)) {
      throw new Error(`unrecognized build argument: ${flag}`);
    }
    if (seen.has(flag)) throw new Error(`duplicate build argument: ${flag}`);
    seen.add(flag);
    if (flag === "--validation" || flag === "--preview" || flag === "--stage-only" || flag === "--debug" || flag === "--dist" || flag === "--untested") {
      if (flag === "--validation") validation = true;
      else if (flag === "--preview") preview = true;
      else if (flag === "--stage-only") stageOnly = true;
      else if (flag === "--debug") debug = true;
      else if (flag === "--untested") untested = true;
      else dist = true;
      continue;
    }
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`missing value for ${flag}`);
    if (flag === "--source") source = value;
    else if (flag === "--engine") engine = value;
    else if (flag === "--repository") repository = value;
    else if (flag === "--version") {
      const trimmed = value.trim();
      if (!trimmed) throw new Error("missing value for --version");
      version = trimmed;
    } else agent = validateAgentSlug(value);
  }
  if (dist && (validation || agent !== undefined || debug)) {
    throw new Error("--dist cannot be combined with --validation, --agent, or --debug");
  }
  if (dist) {
    if (untested) throw new Error("--untested cannot be used for distribution");
    if (!engine || engine === "arc") throw new Error("--dist requires an explicit Arc Engine, normally --engine release");
    if (releaseTag && version && version !== releaseTag) throw new Error(`build version ${version} disagrees with tag ${releaseTag}`);
    version = version ?? (releaseTag || "dev");
    if (version !== "dev" && engine !== "release") throw new Error("a versioned distribution requires --engine release");
  }
  if (preview && (validation || agent !== undefined || debug || dist)) {
    throw new Error("--preview cannot be combined with --validation, --agent, --debug or --dist");
  }
  const session = preview ? previewIdentity : sessionIdentity(validation, agent);
  return {
    source,
    session,
    ...(engine === undefined ? {} : { engine }),
    ...(stageOnly || dist ? { stageOnly: true as const } : {}),
    ...(debug ? { debug: true as const } : {}),
    ...(dist ? { dist: true as const } : {}),
    ...(untested ? { untested: true as const } : {}),
    ...(version === undefined ? {} : { version }),
    ...(repository === undefined ? {} : { repository }),
  };
};
