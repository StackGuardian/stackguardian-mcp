import * as p from "@clack/prompts";
import chalk from "chalk";
import { Option } from "commander";
import type { Command } from "commander";
import type { AgentType } from "../types.js";
import {
  agents,
  buildAgentSelectionChoices,
  detectGlobalAgents,
  detectProjectAgents,
  getAgentTypes,
  type InstallScope,
} from "../agents.js";
import { getLastSelectedAgents, saveSelectedAgents } from "../config.js";
import { listInstalledServers } from "../reader.js";
import { removeServer } from "../lib.js";
import {
  CLI_COMMAND,
  OAUTH_CAPABLE_AGENTS,
  PRESET_EXCLUDED_AGENTS,
  SG_ENVIRONMENTS,
  SG_SERVER_NAME_PREFIX,
  isStackGuardianServer,
  serverNameForOrg,
  buildAuthHeader,
  buildMcpUrl,
  environmentForRegion,
  regionChoices,
  isAllowedApiBase,
  isValidApiKey,
  isValidOrg,
  maskKey,
  normalizeApiBase,
} from "./preset.js";
import {
  deleteCredentials,
  getCredentialsPath,
  isExpired,
  readCredentials,
  writeCredentials,
  type SgCredentials,
} from "./credentials.js";
import { LoginError } from "./auth.js";
import { OAuthError, loginViaGrant, revokeGrant } from "./oauth.js";
import {
  SG_SKILL_NAMES,
  installSkills,
  removeSkills,
  skillsStatus,
} from "./skills.js";
import { oauthFailureReason, track } from "./telemetry.js";
import type { InstallOutcome, MainOptions } from "./types.js";

export interface SgAuthOptions {
  region?: string;
  dashboardUrl?: string;
  org?: string;
  token?: string;
  apiBase?: string;
  /** Commander sets this to false for --no-browser. */
  browser?: boolean;
  loginTimeout?: string;
  /** Hidden --qa: the region picker also offers QA. */
  qa?: boolean;
}

export interface SgInstallOptions {
  agent?: string[];
  all?: boolean;
  yes?: boolean;
  project?: boolean;
  global?: boolean;
  name?: string;
  gitignore?: boolean;
  skipSkills?: boolean;
  auth?: string;
}

export type SgConnectOptions = SgAuthOptions & SgInstallOptions;

export interface SgCommandDeps {
  main: (
    target: string | undefined,
    options: MainOptions,
  ) => Promise<InstallOutcome | undefined>;
  resolveAgentFlags: (flags?: string[]) => AgentType[];
  collect: (value: string, previous: string[]) => string[];
  showLogo: () => void;
}

/** Empty environment variables count as unset. */
function envVar(name: string): string | undefined {
  return process.env[name] || undefined;
}

function isInteractive(): boolean {
  return Boolean(
    process.stdout.isTTY && process.stdin.isTTY && !process.env.CI,
  );
}

function fail(message: string, hint?: string): never {
  p.log.error(message);
  if (hint) p.log.info(hint);
  process.exit(1);
}

function serverUrl(config: Record<string, unknown>): string {
  for (const key of ["url", "serverUrl", "uri"]) {
    const value = config[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
}

/** True when a server entry carries a grant token (`Bearer sgat_…`) in any header map, whatever the agent's format. */
function hasGrantHeader(config: unknown, depth = 0): boolean {
  if (!config || typeof config !== "object" || depth > 3) return false;
  return Object.entries(config as Record<string, unknown>).some(
    ([key, value]) =>
      (key.toLowerCase() === "authorization" &&
        typeof value === "string" &&
        /^Bearer\s+sgat_/i.test(value.trim())) ||
      hasGrantHeader(value, depth + 1),
  );
}

function shortenHome(path: string): string {
  const home = process.env.HOME || process.env.USERPROFILE;
  return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

/** `expires <date>`, `expired <date>`, `no expiry`, or `invalid expiry`. */
function grantValidity(credentials: SgCredentials): string {
  if (!credentials.expiresAt) return "no expiry";
  const at = Date.parse(credentials.expiresAt);
  if (!Number.isFinite(at)) return "invalid expiry";
  return `${isExpired(credentials) ? "expired" : "expires"} ${new Date(at).toLocaleString()}`;
}

function regionOf(apiBase: string): string {
  return SG_ENVIRONMENTS.find((env) => env.apiBase === apiBase)?.id ?? "custom";
}

/** Funnel step 2: a credential is in hand, fresh or reused from an earlier run. */
async function trackLoggedIn(
  credentials: SgCredentials,
  reused: boolean,
): Promise<void> {
  await track("mcp_install_logged_in", {
    auth_mode: credentials.authType,
    reused_saved_credential: reused,
    sg_org: credentials.org,
    sg_region: regionOf(credentials.apiBase),
  });
}

async function chooseRegion(showQa?: boolean): Promise<string> {
  const choice = await p.select({
    message: "Where is your StackGuardian account?",
    options: regionChoices(showQa).map((env) => ({
      value: env.id,
      label: env.label,
    })),
  });
  if (p.isCancel(choice)) {
    p.cancel("Cancelled");
    process.exit(0);
  }
  return choice as string;
}

/** Dashboard origin the grant sign-in belongs to. */
async function resolveDashboard(options: SgAuthOptions): Promise<string> {
  if (options.dashboardUrl) {
    let url: URL;
    try {
      url = new URL(options.dashboardUrl);
    } catch {
      return fail(`--dashboard-url is not a URL: ${options.dashboardUrl}`);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return fail("--dashboard-url must be http(s)");
    }
    return url.origin;
  }
  const region =
    options.region ??
    envVar("SG_REGION") ??
    (isInteractive()
      ? await chooseRegion(options.qa)
      : fail(
          "Pass --region eu|us (or --dashboard-url) when running without a terminal.",
        ));
  const env = environmentForRegion(region);
  if (!env) {
    return fail(
      `Unknown region "${region}". Use eu, us or qa (or --dashboard-url for another environment).`,
    );
  }
  return env.dashboardUrl;
}

async function credentialsFromToken(
  options: SgAuthOptions,
  token: string,
): Promise<SgCredentials> {
  if (!isValidApiKey(token)) {
    fail("The token does not look like a StackGuardian API key.");
  }
  const org = options.org ?? envVar("SG_ORG");
  if (!org) fail("--org is required with --token (or set SG_ORG).");
  if (!isValidOrg(org)) fail(`Invalid organization name: ${org}`);
  let apiBase = options.apiBase ?? envVar("SG_API_BASE");
  let dashboardUrl = options.dashboardUrl ?? "";
  if (!apiBase) {
    const region = options.region ?? envVar("SG_REGION");
    if (!region) {
      fail("Pass --api-base or --region with --token.");
    }
    const env = environmentForRegion(region);
    if (!env) fail(`Unknown region "${region}". Use eu, us or qa.`);
    apiBase = env.apiBase;
    dashboardUrl = dashboardUrl || env.dashboardUrl;
  } else if (!isAllowedApiBase(apiBase, ["localhost", "127.0.0.1"])) {
    fail(
      `--api-base must be an https StackGuardian host, got ${apiBase}`,
      "Example: --api-base https://api.app.stackguardian.io/api/v1",
    );
  }
  const credentials: SgCredentials = {
    apiBase: normalizeApiBase(apiBase),
    dashboardUrl,
    org,
    obtainedAt: new Date().toISOString(),
    authType: "apikey",
    apiKey: token,
  };
  const path = writeCredentials(credentials);
  p.log.success(
    `Saved credentials for ${chalk.cyan(org)} to ${shortenHome(path)}`,
  );
  await trackLoggedIn(credentials, false);
  return credentials;
}

/** Both URLs must be known before the browser opens, so --dashboard-url needs --api-base. */
async function resolveGrantEnvironment(
  options: SgAuthOptions,
): Promise<{ apiBase: string; dashboardUrl: string }> {
  const dashboardUrl = await resolveDashboard(options);
  const apiBase = options.apiBase ?? envVar("SG_API_BASE");
  if (apiBase) {
    if (!isAllowedApiBase(apiBase, ["localhost", "127.0.0.1"])) {
      fail(`--api-base must be an https StackGuardian host, got ${apiBase}`);
    }
    return { apiBase: normalizeApiBase(apiBase), dashboardUrl };
  }
  const env = SG_ENVIRONMENTS.find((e) => e.dashboardUrl === dashboardUrl);
  if (!env) {
    fail("Pass --api-base together with --dashboard-url for --auth grant.");
  }
  return { apiBase: env.apiBase, dashboardUrl };
}

/** A grant token from the StackGuardian OAuth broker (authorization code + PKCE). */
async function credentialsFromGrant(
  options: SgAuthOptions,
  forceLogin = false,
): Promise<SgCredentials> {
  if (options.token ?? envVar("SG_API_KEY")) {
    fail(
      "--token (or SG_API_KEY) cannot be used with --auth grant.",
      "Drop it to approve a grant in the browser, or pass --auth apikey to use the key.",
    );
  }
  if (options.org && !isValidOrg(options.org)) {
    fail(`Invalid organization name: ${options.org}`);
  }
  const { apiBase, dashboardUrl } = await resolveGrantEnvironment(options);
  const saved = forceLogin ? null : readCredentials();
  if (
    saved &&
    saved.authType === "grant" &&
    !isExpired(saved) &&
    saved.apiBase === apiBase &&
    (!options.org || options.org === saved.org)
  ) {
    p.log.info(
      `Using the saved grant for ${chalk.cyan(saved.org)} (${saved.dashboardUrl || saved.apiBase}). Run ${chalk.cyan(`${CLI_COMMAND} logout`)} first to request a new one.`,
    );
    await trackLoggedIn(saved, true);
    return saved;
  }

  const timeoutSeconds = Number(options.loginTimeout ?? "300");
  const spinner = p.spinner();
  let result;
  try {
    result = await loginViaGrant({
      apiBase,
      dashboardUrl,
      org: options.org,
      timeoutMs:
        (Number.isFinite(timeoutSeconds) ? timeoutSeconds : 300) * 1000,
      openBrowser: options.browser === false ? async () => false : undefined,
      onAuthUrl: (url) => {
        p.log.step(
          options.browser === false
            ? "Open this link in your browser to approve the access:"
            : "Opening your browser to approve access for this machine…",
        );
        p.log.message(chalk.cyan(url));
        if (options.browser !== false) {
          p.log.info("If the browser does not open, paste the link yourself.");
        }
        spinner.start(
          "Waiting for you to choose an organization, roles and expiry in the browser…",
        );
      },
    });
  } catch (error) {
    spinner.stop("The grant was not issued");
    // Codes only, never the message: it can echo broker or user input.
    await track("mcp_install_login_failed", {
      auth_mode: "grant",
      reason:
        error instanceof LoginError
          ? error.code
          : error instanceof OAuthError
            ? oauthFailureReason(error.error)
            : "error",
      sg_region: regionOf(apiBase),
    });
    if (error instanceof LoginError && error.code === "cancelled") {
      fail("Cancelled in the browser.");
    }
    fail(
      error instanceof Error ? error.message : String(error),
      `Run again, or use an API key instead: ${CLI_COMMAND} --token <api-key> --org <org> --region eu|us`,
    );
  }
  spinner.stop(
    `Access granted · organization ${chalk.cyan(result.org)}${result.roles.length > 0 ? ` · roles ${result.roles.join(", ")}` : ""}`,
  );
  const credentials: SgCredentials = {
    apiBase,
    dashboardUrl,
    org: result.org,
    obtainedAt: new Date().toISOString(),
    authType: "grant",
    accessToken: result.accessToken,
    expiresAt:
      typeof result.expiresIn === "number"
        ? new Date(Date.now() + result.expiresIn * 1000).toISOString()
        : null,
  };
  const path = writeCredentials(credentials);
  p.log.info(`Credentials saved to ${shortenHome(path)}`);
  await trackLoggedIn(credentials, false);
  return credentials;
}

/**
 * API-key mode never opens the dashboard. Order: explicit token → the key an
 * earlier run saved (unless the caller asks for a different org/environment
 * or `forceLogin`) → fail.
 */
export async function resolveCredentials(
  options: SgAuthOptions,
  forceLogin = false,
): Promise<SgCredentials> {
  const token = options.token ?? envVar("SG_API_KEY");
  if (token) return credentialsFromToken(options, token);

  // A grant belongs to --auth grant: it is never reused as an API key.
  const saved = readCredentials();
  if (!forceLogin && saved?.authType === "apikey" && !isExpired(saved)) {
    let requestedOrigin: string | undefined;
    if (options.dashboardUrl) {
      try {
        requestedOrigin = new URL(options.dashboardUrl).origin;
      } catch {
        fail(`--dashboard-url is not a URL: ${options.dashboardUrl}`);
      }
    }
    const orgMatches = !options.org || options.org === saved.org;
    const envMatches =
      (!options.region ||
        environmentForRegion(options.region)?.dashboardUrl ===
          saved.dashboardUrl) &&
      (!requestedOrigin || requestedOrigin === saved.dashboardUrl);
    if (orgMatches && envMatches) {
      p.log.info(
        `Using saved credentials for ${chalk.cyan(saved.org)} (${saved.dashboardUrl || saved.apiBase}). Run ${chalk.cyan(`${CLI_COMMAND} login`)} to switch.`,
      );
      await trackLoggedIn(saved, true);
      return saved;
    }
  }
  return fail(
    "API-key mode needs the key: pass --token <api-key> (or SG_API_KEY) with --org and --region.",
    `To sign in through the browser instead, run ${CLI_COMMAND} --auth grant.`,
  );
}

/**
 * Without --auth, a key means apikey (one passed in, or one an earlier run
 * saved when `savedKeyCounts`). Otherwise connect writes a headerless entry
 * the agent signs in to itself (`oauth`); login, which exists to save a
 * credential, asks for a grant.
 */
function authMode(
  options: SgConnectOptions,
  savedKeyCounts: boolean,
  noKeyDefault: "oauth" | "grant",
): string {
  if (options.auth) return options.auth.toLowerCase();
  const hasKey =
    Boolean(options.token ?? envVar("SG_API_KEY")) ||
    (savedKeyCounts && readCredentials()?.authType === "apikey");
  return hasKey ? "apikey" : noKeyDefault;
}

function scopeOf(options: SgInstallOptions): InstallScope {
  return options.project ? "local" : "global";
}

/** Agents for the preset: explicit flags, everything, or an interactive/detected pick — never the excluded ones. */
async function chooseAgents(
  options: SgInstallOptions,
  deps: SgCommandDeps,
  allowed: AgentType[],
  authMode: SgInstallTarget["authMode"],
): Promise<AgentType[]> {
  if (options.agent && options.agent.length > 0) {
    const requested = deps.resolveAgentFlags(options.agent);
    const dropped = requested.filter((a) => !allowed.includes(a));
    const project = Boolean(options.project);
    if (dropped.length > 0) warnSkipped(dropped, authMode, true, project);
    const kept = requested.filter((a) => allowed.includes(a));
    if (kept.length === 0) fail("No supported agents selected.");
    return kept;
  }
  const project = Boolean(options.project);
  if (options.all) {
    warnSkippedForOAuth(getAgentTypes(), allowed, authMode, project);
    return allowed;
  }

  const scope = scopeOf(options);
  const found =
    scope === "global" ? await detectGlobalAgents() : detectProjectAgents();
  warnSkippedForOAuth(found, allowed, authMode, project);
  const detected = found.filter((a) => allowed.includes(a));

  if (options.yes || !isInteractive()) {
    if (
      detected.length === 0 &&
      authMode === "oauth" &&
      found.some((a) => !isPresetExcluded(a))
    ) {
      fail(
        "None of the detected agents can sign in to StackGuardian on their own.",
        "Use one of the commands above to install with a stored credential.",
      );
    }
    if (detected.length === 0) {
      fail(
        "No coding agents detected on this machine.",
        "Pass -a <agent> (see list-agents) or --all.",
      );
    }
    p.log.info(
      `Installing to detected agents: ${detected.map((a) => agents[a].displayName).join(", ")}`,
    );
    return detected;
  }

  const routing = new Map<AgentType, InstallScope>();
  for (const a of allowed) routing.set(a, scope);
  let lastSelected: string[] | undefined;
  try {
    lastSelected = await getLastSelectedAgents();
  } catch {
    // ignore
  }
  const { choices, initialValues } = buildAgentSelectionChoices({
    availableAgents: allowed,
    detectedAgents: detected,
    agentRouting: routing,
    lastSelected,
  });
  const selected = await p.multiselect({
    // clack shows the keys only after an empty submit; keep them on screen.
    message: `Which coding agents should get the StackGuardian server?\n${chalk.gray("│")}  ${chalk.dim("space to select/unselect · enter to continue")}`,
    options: choices,
    required: true,
    initialValues: initialValues.length > 0 ? initialValues : detected,
  });
  if (p.isCancel(selected)) {
    p.cancel("Cancelled");
    process.exit(0);
  }
  const picked = selected as AgentType[];
  try {
    await saveSelectedAgents(picked);
  } catch {
    // best effort
  }
  return picked;
}

/** Agents the preset can never write, whatever the mode: Claude Desktop is stdio-only, fx only sends `Bearer`. */
function isPresetExcluded(agent: AgentType): boolean {
  return PRESET_EXCLUDED_AGENTS.includes(agent);
}

function displayNames(list: AgentType[]): string {
  return list.map((a) => agents[a].displayName).join(", ");
}

/**
 * Tells the user why agents were left out. In OAuth mode an agent that cannot
 * sign in itself still works with a grant or an API key, so say how.
 */
function warnSkipped(
  dropped: AgentType[],
  authMode: SgInstallTarget["authMode"],
  requested: boolean,
  project: boolean,
): void {
  const excluded = dropped.filter(isPresetExcluded);
  const needCredential = dropped.filter((a) => !isPresetExcluded(a));
  if (excluded.length > 0) {
    p.log.warn(
      `Skipping ${displayNames(excluded)}: not supported by the StackGuardian preset (${displayNames([...PRESET_EXCLUDED_AGENTS])} cannot use an API-key header).`,
    );
  }
  if (authMode !== "oauth" || needCredential.length === 0) return;
  // A long list (e.g. --all) would bury the commands; name the agents once instead.
  const agentFlags =
    needCredential.length > 3
      ? "-a <agent>"
      : needCredential.map((a) => `-a ${a}`).join(" ");
  const flags = project ? `--project ${agentFlags}` : agentFlags;
  p.log.warn(
    [
      `${requested ? "Skipping" : "Not installing to"} ${displayNames(needCredential)}: ${needCredential.length === 1 ? "it can't" : "they can't"} sign in to StackGuardian on ${needCredential.length === 1 ? "its" : "their"} own. Install with a stored credential instead:`,
      `  ${CLI_COMMAND} --auth grant ${flags}`,
      `  ${CLI_COMMAND} --auth apikey --token <api-key> --org <org> --region eu|us ${flags}`,
    ].join("\n"),
  );
}

function warnSkippedForOAuth(
  candidates: AgentType[],
  allowed: AgentType[],
  authMode: SgInstallTarget["authMode"],
  project: boolean,
): void {
  if (authMode !== "oauth") return;
  const left = candidates.filter(
    (a) => !allowed.includes(a) && !isPresetExcluded(a),
  );
  if (left.length > 0) warnSkipped(left, authMode, false, project);
}

function reportSkills(
  results: ReturnType<typeof installSkills>,
  scope: InstallScope,
): void {
  const byAgent = new Map<AgentType, ReturnType<typeof installSkills>>();
  for (const r of results) {
    const list = byAgent.get(r.agent) ?? [];
    list.push(r);
    byAgent.set(r.agent, list);
  }
  const lines: string[] = [];
  for (const [agent, list] of byAgent) {
    const ok = list.filter((r) => !r.error && r.mode !== "skipped");
    const errors = list.filter((r) => r.error);
    const skipped = list.filter((r) => !r.error && r.mode === "skipped");
    const name = agents[agent].displayName;
    if (ok.length > 0) {
      const where = ok[0]!.linkPath ?? ok[0]!.canonicalPath;
      const dir = where.slice(0, where.lastIndexOf("/"));
      lines.push(
        `${chalk.green("✓")} ${name}: ${ok.length} skills → ${chalk.dim(shortenHome(dir))}${ok.some((r) => r.mode === "copy") ? chalk.dim(" (copied)") : ""}`,
      );
    } else if (skipped.length === list.length) {
      lines.push(
        `${chalk.dim("–")} ${name}: no skills directory for this agent`,
      );
    }
    for (const r of errors) {
      lines.push(
        `${chalk.red("✗")} ${name}: ${r.skill}: ${chalk.dim(r.error)}`,
      );
    }
  }
  if (lines.length > 0) {
    p.note(
      lines.join("\n"),
      `Skills (${scope === "global" ? "user" : "project"} scope)`,
    );
  }
}

/** What the install step needs to know about the server it writes. */
interface SgInstallTarget {
  authMode: "apikey" | "grant" | "oauth";
  apiBase: string;
  org: string;
  headers: string[];
  allowed: AgentType[];
}

function installTargetFor(credentials: SgCredentials): SgInstallTarget {
  return {
    authMode: credentials.authType,
    apiBase: credentials.apiBase,
    org: credentials.org,
    headers: [buildAuthHeader(credentials)],
    allowed: getAgentTypes().filter((a) => !PRESET_EXCLUDED_AGENTS.includes(a)),
  };
}

function warnProjectScope(options: SgInstallOptions): void {
  if (options.project) {
    p.log.warn(
      "Project scope writes the credential into files in this directory; they will be added to .gitignore.",
    );
  }
}

/** Funnel step 1, awaited: an early `fail` or Ctrl-C exits the process before a pending request lands. */
async function trackStarted(
  command: "connect" | "login",
  auth: string,
  options: SgConnectOptions,
): Promise<void> {
  await track("mcp_install_started", {
    command,
    auth_mode: auth,
    scope: scopeOf(options),
    interactive: isInteractive(),
  });
}

/**
 * OAuth mode: no credential is stored. Each agent signs in through the
 * StackGuardian OAuth server on first use, and again (or silently, where the
 * server issues refresh tokens) when its access ends.
 */
async function oauthTarget(
  options: SgConnectOptions,
): Promise<SgInstallTarget> {
  p.log.info(
    "OAuth sign-in: no credential is stored here. Each agent signs you in to StackGuardian in the browser the first time it connects.",
  );
  const interactive = isInteractive();
  const orgFlag = options.org ?? envVar("SG_ORG");
  const regionFlag = options.region ?? envVar("SG_REGION");
  if (!interactive && (!orgFlag || !regionFlag)) {
    fail(
      "Pass --org <org> and --region eu|us when running without a terminal.",
      `To store a credential instead: ${CLI_COMMAND} --token <api-key> --org <org> --region eu|us`,
    );
  }
  // Region first, as in the grant flow and the docs.
  const region = regionFlag ?? (await chooseRegion(options.qa));
  const env = environmentForRegion(region);
  if (!env) fail(`Unknown region "${region}".`);
  const orgInput =
    orgFlag ??
    (await p.text({
      message: "Organization name",
      validate: (v) =>
        isValidOrg(v) ? undefined : "Letters, digits, - and _ only",
    }));
  if (p.isCancel(orgInput)) {
    p.cancel("Cancelled");
    process.exit(0);
  }
  const org = orgInput as string;
  if (!isValidOrg(org)) fail(`Invalid organization name: ${org}`);
  if (options.apiBase && !isAllowedApiBase(options.apiBase)) {
    fail(
      `--api-base must be an https StackGuardian host, got ${options.apiBase}`,
    );
  }
  noteUnusedGrant();
  return {
    authMode: "oauth",
    apiBase: options.apiBase ?? env.apiBase,
    org,
    headers: [],
    allowed: OAUTH_CAPABLE_AGENTS.filter((a) => !isPresetExcluded(a)),
  };
}

/**
 * A grant saved by an earlier run stays valid on the server. It is not revoked
 * here: entries in other agents or projects may still carry it as a header.
 */
function noteUnusedGrant(): void {
  const saved = readCredentials();
  if (saved?.authType !== "grant") return;
  if (isExpired(saved)) {
    p.log.info(
      `The saved grant for ${chalk.cyan(saved.org)} has expired. Run ${chalk.cyan(`${CLI_COMMAND} logout`)} to delete it.`,
    );
    return;
  }
  p.log.info(
    `The saved grant for ${chalk.cyan(saved.org)} is not used by this install. Once no agent needs it, run ${chalk.cyan(`${CLI_COMMAND} logout`)} to revoke it.`,
  );
}

export async function runConnect(
  options: SgConnectOptions,
  deps: SgCommandDeps,
): Promise<void> {
  deps.showLogo();
  console.log();
  const auth = authMode(options, true, "oauth");
  if (auth !== "apikey" && auth !== "grant" && auth !== "oauth") {
    fail(`--auth must be apikey, grant or oauth, got ${options.auth}`);
  }
  await trackStarted("connect", auth, options);
  if (auth !== "oauth") warnProjectScope(options);

  let target: SgInstallTarget;

  if (auth === "oauth") {
    target = await oauthTarget(options);
  } else {
    target = installTargetFor(
      auth === "grant"
        ? await credentialsFromGrant(options)
        : await resolveCredentials(options),
    );
  }

  await installServerAndSkills(target, options, deps);
}

const SUGGESTED_PROMPTS = [
  "Deploy the Terraform in this repo and show me the plan before apply",
  "Create an OpenTofu workflow for this repo that waits for my approval",
  "Run our Ansible playbook as a StackGuardian workflow",
  "Why did my latest deployment fail? Show me the logs",
];

/** Agent pick, server entry, skills and the closing note: everything after the credential. */
async function installServerAndSkills(
  { authMode, apiBase, org, headers, allowed }: SgInstallTarget,
  options: SgConnectOptions,
  deps: SgCommandDeps,
): Promise<void> {
  const targetAgents = await chooseAgents(options, deps, allowed, authMode);
  const url = buildMcpUrl(apiBase, org);
  const outcome = await deps.main(url, {
    name: options.name ?? serverNameForOrg(org),
    transport: "http",
    header: headers,
    agent: targetAgents,
    global: !options.project,
    local: Boolean(options.project),
    yes: options.yes,
    gitignore: Boolean(options.project) || Boolean(options.gitignore),
    noLogo: true,
  });
  if (!outcome) return;

  const installed = [...outcome.results.entries()]
    .filter(([, r]) => r.success)
    .map(([agent]) => agent);
  if (installed.length === 0) return;
  const scope = outcome.routing.get(installed[0]!) ?? scopeOf(options);

  const skillResults = options.skipSkills
    ? []
    : installSkills(installed, scope, process.cwd());
  if (!options.skipSkills) reportSkills(skillResults, scope);
  const skillsInstalled = skillResults.filter(
    (r) => !r.error && r.mode !== "skipped",
  ).length;
  // Funnel step 3: at least one agent has the server.
  await track("mcp_install_completed", {
    auth_mode: authMode,
    agents: installed,
    agent_count: installed.length,
    failed_agent_count: outcome.results.size - installed.length,
    scope,
    skills_installed: skillsInstalled > 0,
    failed_skill_count: skillResults.filter((r) => r.error).length,
    sg_org: org,
    sg_region: regionOf(apiBase),
  });

  p.note(
    [
      `Restart your agents to pick up ${chalk.cyan(outcome.serverName)}.`,
      `Claude Code: ${chalk.cyan("/mcp")} lists the server; the skills appear as ${SG_SKILL_NAMES.map((s) => chalk.cyan(`/${s}`)).join(", ")}.`,
      `Check anytime with ${chalk.cyan(`${CLI_COMMAND} status`)}; remove with ${chalk.cyan(`${CLI_COMMAND} remove`)}.`,
      "",
      "Try asking your agent:",
      ...SUGGESTED_PROMPTS.map((prompt) => `  ${chalk.cyan(`"${prompt}"`)}`),
    ].join("\n"),
    "Next steps",
  );
}

export async function runLogin(
  options: SgConnectOptions,
  deps: SgCommandDeps,
): Promise<void> {
  deps.showLogo();
  console.log();
  // login always signs in afresh, so a saved key does not choose the mode.
  const auth = authMode(options, false, "grant");
  if (auth === "oauth") {
    fail(
      "login is not needed with --auth oauth: each agent signs in on first use",
    );
  }
  if (auth !== "apikey" && auth !== "grant") {
    fail(`--auth must be apikey, grant or oauth, got ${options.auth}`);
  }
  await trackStarted("login", auth, options);
  // login always signs in afresh, so a grant login always asks for consent again.
  const grant = auth === "grant";
  const credentials = grant
    ? await credentialsFromGrant(options, true)
    : await resolveCredentials(options, true);
  // Without a terminal nobody can pick agents, so login stops at the saved credential.
  if (!isInteractive()) {
    p.outro(
      grant
        ? `Grant saved for ${chalk.cyan(credentials.org)}. Run ${chalk.cyan(`${CLI_COMMAND} --auth grant`)} to install the server and skills.`
        : `Signed in to ${chalk.cyan(credentials.org)}. Run ${chalk.cyan(CLI_COMMAND)} to install the server and skills.`,
    );
    return;
  }
  warnProjectScope(options);
  await installServerAndSkills(installTargetFor(credentials), options, deps);
}

export async function runLogout(
  options: SgInstallOptions & { purge?: boolean },
  deps: SgCommandDeps,
): Promise<void> {
  deps.showLogo();
  console.log();
  const saved = readCredentials();
  // A grant is this install's alone, so logging out ends it on the server too. The saved
  // API base is checked like any other: the token only ever goes to a StackGuardian host.
  const revoked =
    saved?.authType === "grant" &&
    saved.accessToken !== undefined &&
    isAllowedApiBase(saved.apiBase, ["localhost", "127.0.0.1"]) &&
    (await revokeGrant(saved.apiBase, saved.accessToken, saved.org));
  const removed = deleteCredentials();
  p.log[removed ? "success" : "info"](
    removed
      ? `Removed ${shortenHome(getCredentialsPath())}`
      : "No saved credentials.",
  );
  if (options.purge) {
    await runRemove({ ...options, yes: true }, deps, false);
  }
  p.outro(
    saved?.authType === "grant"
      ? revoked
        ? "The grant was revoked."
        : "The grant could not be revoked: it stays active until you revoke it from Profile → Connected apps."
      : "The API key itself stays valid; rotate it from Profile → API keys in the dashboard if needed.",
  );
}

/** An entry still carrying a grant header, with what is needed to print the command that replaces it. */
interface StaleGrantEntry {
  agent: AgentType;
  scope: InstallScope;
  serverName: string;
  url: string;
}

const ORG_URL_PATTERN = /\/orgs\/([A-Za-z0-9_-]{1,128})\/mcp\/?$/;

/** The connect command that rewrites this entry headerless: same scope, org, region and name. */
function oauthFixFlags(entry: StaleGrantEntry): string {
  const flags = ["--auth oauth"];
  if (entry.scope === "local") flags.push("--project");
  const org = ORG_URL_PATTERN.exec(entry.url)?.[1];
  if (org) {
    flags.push(`--org ${org}`);
    const region = regionOf(entry.url.slice(0, entry.url.indexOf("/orgs/")));
    if (region !== "custom") flags.push(`--region ${region}`);
  }
  if (!org || entry.serverName !== serverNameForOrg(org)) {
    flags.push(`--name ${entry.serverName}`);
  }
  return flags.join(" ");
}

/** One command per distinct set of flags, each naming the agents it fixes. */
function oauthFixCommands(entries: StaleGrantEntry[]): string[] {
  const byFlags = new Map<string, Set<AgentType>>();
  for (const entry of entries) {
    const key = oauthFixFlags(entry);
    byFlags.set(key, (byFlags.get(key) ?? new Set()).add(entry.agent));
  }
  return [...byFlags].map(
    ([flags, list]) =>
      `${CLI_COMMAND} ${flags} ${[...list].map((a) => `-a ${a}`).join(" ")}`,
  );
}

function hasAuthorizationHeader(config: unknown, depth = 0): boolean {
  if (!config || typeof config !== "object" || depth > 3) return false;
  return Object.entries(config as Record<string, unknown>).some(
    ([key, value]) =>
      key.toLowerCase() === "authorization" ||
      hasAuthorizationHeader(value, depth + 1),
  );
}

export async function runStatus(deps: SgCommandDeps): Promise<void> {
  deps.showLogo();
  console.log();

  const allAgents = getAgentTypes().filter(
    (a) => !PRESET_EXCLUDED_AGENTS.includes(a),
  );
  const lines: string[] = [];
  const staleGrants: StaleGrantEntry[] = [];
  let oauthEntries = 0;
  for (const scope of ["global", "local"] as InstallScope[]) {
    const servers = await listInstalledServers({
      global: scope === "global",
      agents: allAgents,
      cwd: process.cwd(),
    });
    const skills = skillsStatus(allAgents, scope, process.cwd());
    for (const entry of servers) {
      const matches = entry.servers.filter((s) =>
        isStackGuardianServer(s.serverName, serverUrl(s.config)),
      );
      const skillCount = skills.get(entry.agentType)?.length ?? 0;
      if (matches.length === 0 && skillCount === 0) continue;
      const canOAuth = OAUTH_CAPABLE_AGENTS.includes(entry.agentType);
      const where = `${entry.displayName} (${scope === "global" ? "user" : "project"})`;
      const skillNote =
        skillCount > 0 ? chalk.dim(` · ${skillCount} skills`) : "";
      if (matches.length === 0) {
        lines.push(`${chalk.yellow("–")} ${where}: no server${skillNote}`);
        continue;
      }
      for (const match of matches) {
        const url = serverUrl(match.config);
        const staleGrant = canOAuth && hasGrantHeader(match.config);
        if (staleGrant) {
          staleGrants.push({
            agent: entry.agentType,
            scope,
            serverName: match.serverName,
            url,
          });
        }
        if (canOAuth && !hasAuthorizationHeader(match.config)) oauthEntries++;
        lines.push(
          `${chalk.green("✓")} ${where}: ${match.serverName} → ${url}${skillNote}${staleGrant ? chalk.yellow(" · fixed grant token") : ""}`,
        );
      }
    }
  }

  const saved = readCredentials();
  if (saved) {
    const grant = saved.authType === "grant";
    const secret = (grant ? saved.accessToken : saved.apiKey) ?? "";
    p.note(
      [
        `Organization: ${saved.org}`,
        `API: ${saved.apiBase}`,
        `Dashboard: ${saved.dashboardUrl || "-"}`,
        `${grant ? "Grant token" : "Key"}: ${maskKey(secret)} (obtained ${saved.obtainedAt})`,
        ...(grant ? [`Validity: ${grantValidity(saved)}`] : []),
        `File: ${shortenHome(getCredentialsPath())}`,
        ...(grant && isExpired(saved)
          ? [
              "",
              `This grant has expired. Run ${CLI_COMMAND} to reconnect your agents with OAuth sign-in, or ${CLI_COMMAND} --auth grant for a new grant. Then run ${CLI_COMMAND} logout to delete this file.`,
            ]
          : []),
      ].join("\n"),
      "Credentials",
    );
  } else if (oauthEntries > 0) {
    p.log.info(
      "No credential is stored here: your agents sign in to StackGuardian themselves.",
    );
  } else {
    p.log.info(`Not connected yet. Run ${CLI_COMMAND} to connect your agents.`);
  }

  if (lines.length > 0) {
    p.note(lines.join("\n"), "Installed");
    if (staleGrants.length > 0) {
      p.log.warn(
        [
          `Entries marked "fixed grant token" stop working when the grant expires, and the agent's Reconnect can't renew them. Switch them to OAuth sign-in:`,
          ...oauthFixCommands(staleGrants).map((c) => `  ${c}`),
        ].join("\n"),
      );
    }
  } else {
    p.log.info("The StackGuardian server is not installed in any agent yet.");
  }
  p.outro("Done");
}

export async function runRemove(
  options: SgInstallOptions,
  deps: SgCommandDeps,
  banner = true,
): Promise<void> {
  if (banner) {
    deps.showLogo();
    console.log();
  }
  const scope = scopeOf(options);
  const explicitName = options.name;
  const targets =
    options.agent && options.agent.length > 0
      ? deps.resolveAgentFlags(options.agent)
      : getAgentTypes().filter((a) => !PRESET_EXCLUDED_AGENTS.includes(a));

  if (!options.yes && isInteractive()) {
    const confirmed = await p.confirm({
      message: `Remove ${explicitName ? `the ${explicitName} server` : "the StackGuardian MCP server entries and the StackGuardian skills"} from ${targets.length} agent${targets.length === 1 ? "" : "s"} (${scope === "global" ? "user" : "project"} scope)?`,
    });
    if (p.isCancel(confirmed) || !confirmed) {
      p.cancel("Cancelled");
      process.exit(0);
    }
  }

  const lines: string[] = [];
  let failures = 0;
  for (const agent of targets) {
    if (scope === "local" && !agents[agent].localConfigPath) continue;
    // Without --name, remove every entry of ours in this agent (any org, either name generation).
    const names = explicitName
      ? [explicitName]
      : await stackGuardianServerNames(agent, scope);
    for (const name of names) {
      const result = removeServer(agent, name, {
        local: scope === "local",
        cwd: process.cwd(),
      });
      if (!result.success) {
        failures++;
        lines.push(
          `${chalk.red("✗")} ${agents[agent].displayName}: ${chalk.dim(result.error)}`,
        );
      } else if (result.removed) {
        lines.push(
          `${chalk.green("✓")} ${agents[agent].displayName}: removed ${name} from ${chalk.dim(shortenHome(result.path))}`,
        );
      }
    }
  }
  // --name drops one organization's entry; the skills stay for the others.
  if (!explicitName) {
    const skills = removeSkills(targets, scope, process.cwd());
    if (skills.removed.length > 0) {
      lines.push(
        `${chalk.green("✓")} skills: removed ${skills.removed.length} entr${skills.removed.length === 1 ? "y" : "ies"}`,
      );
    }
    for (const error of skills.errors) {
      failures++;
      lines.push(`${chalk.red("✗")} skills: ${chalk.dim(error)}`);
    }
  }
  if (lines.length > 0) p.note(lines.join("\n"), "Removed");
  else p.log.info("Nothing to remove.");
  if (failures > 0) process.exitCode = 1;
  if (banner)
    p.outro(failures > 0 ? chalk.yellow("Removed with errors") : "Done");
}

async function stackGuardianServerNames(
  agent: AgentType,
  scope: InstallScope,
): Promise<string[]> {
  const listed = await listInstalledServers({
    global: scope === "global",
    agents: [agent],
    cwd: process.cwd(),
  });
  return listed.flatMap((entry) =>
    entry.servers
      .filter((s) => isStackGuardianServer(s.serverName, serverUrl(s.config)))
      .map((s) => s.serverName),
  );
}

function addAuthOptions(command: Command): Command {
  return command
    .option(
      "--region <eu|us|qa>",
      "StackGuardian region (prompted when omitted)",
    )
    .addOption(new Option("--qa", "Offer QA in the region prompt").hideHelp())
    .option(
      "--dashboard-url <url>",
      "Dashboard URL for another environment (e.g. http://localhost:3000)",
    )
    .option(
      "--org <org>",
      "Organization to connect (pre-selected in the browser; required with --token)",
    )
    .option(
      "--token <api-key>",
      "Use this API key instead of signing in through the browser (needs --org and --region or --api-base)",
    )
    .option(
      "--api-base <url>",
      "API base for --token or --auth grant, e.g. https://api.app.stackguardian.io/api/v1",
    )
    .option(
      "--no-browser",
      "Print the sign-in link instead of opening a browser",
    )
    .option(
      "--login-timeout <seconds>",
      "How long to wait for the browser (default 300)",
    );
}

export function registerSgCommands(
  program: Command,
  deps: SgCommandDeps,
): void {
  addAuthOptions(program)
    .option(
      "--project",
      "Install into the current project instead of your user profile (implies --gitignore)",
    )
    .option("--skip-skills", "Do not install the StackGuardian skills")
    .option(
      "--auth <apikey|grant|oauth>",
      "Credential mode (default: apikey when a key is given, otherwise oauth). oauth stores nothing and each agent signs in itself (agents with built-in MCP OAuth only), grant signs in through the browser for a scoped grant token written as a header, apikey takes the key from --token",
    );

  addAuthOptions(
    program
      .command("login")
      .description(
        "Sign in through the StackGuardian dashboard, save the credential, then pick the agents to install to",
      ),
  ).action(async (_options: SgAuthOptions, command: Command) => {
    await runLogin(command.optsWithGlobals() as SgConnectOptions, deps);
  });

  program
    .command("logout")
    .description("Forget the saved credential")
    .option(
      "--purge",
      "Also remove the server entry and skills from every agent",
    )
    .option("--project", "With --purge: project scope instead of user scope")
    .option(
      "-a, --agent <agent>",
      "With --purge: only these agents",
      deps.collect,
      [],
    )
    .action(async (_options: unknown, command: Command) => {
      await runLogout(
        command.optsWithGlobals() as SgInstallOptions & { purge?: boolean },
        deps,
      );
    });

  program
    .command("status")
    .description(
      "Show the saved credential and where the server and skills are installed",
    )
    .action(async () => {
      await runStatus(deps);
    });

  program
    .command("remove")
    .description("Remove the StackGuardian server and skills from your agents")
    .option(
      "-a, --agent <agent>",
      "Only these agents (repeatable)",
      deps.collect,
      [],
    )
    .option("--project", "Project scope instead of user scope")
    .option(
      "-n, --name <name>",
      `Only this server entry, keeping the skills (default: every ${SG_SERVER_NAME_PREFIX}-<org> entry and the skills)`,
    )
    .option("-y, --yes", "Do not ask for confirmation")
    .action(async (_options: unknown, command: Command) => {
      await runRemove(command.optsWithGlobals() as SgInstallOptions, deps);
    });
}
