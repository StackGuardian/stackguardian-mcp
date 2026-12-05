# Changelog

## 1.4.0

- Running the tool without a key now sets up **OAuth sign-in** for agents that support it (Claude Code, VS Code, Cursor, Codex, Gemini CLI, Windsurf): it writes the server without a credential, and the agent signs you in to StackGuardian in the browser the first time it connects. When that access ends, the agent's own reconnect (in Claude Code, `/mcp` → _Reconnect_) signs you in again. Before, the tool wrote a grant token into each agent as a fixed `Authorization` header. When the grant expired, the agent got "unauthorized", Claude Code's _Reconnect_ couldn't help, and the only way out was to remove the server and add it again. Pass `--org` and `--region` when there's no terminal.
- Running the tool again without a key (for example after your grant expired) replaces the header in those agents' entries with a headerless entry. A saved grant is left valid; the tool tells you to run `logout` to revoke it once no agent uses it.
- Agents that can't sign in themselves are no longer installed in the default mode. The tool names them and prints the `--auth grant` and `--auth apikey` commands that install to them. `-a` with only such agents fails with the same commands.
- `status` flags entries that still carry a fixed grant token and an expired saved grant. For each entry it prints the command that switches it to OAuth sign-in, keeping its scope (`--project`), organization, region and entry name. With no saved credential and agents that sign in themselves, it says so instead of suggesting `login`.
- The region prompt comes before the organization prompt, as in the grant flow.
- `--auth grant` still writes a grant token as a header, and `login` without a key still signs in for a grant. API keys (`--token`, `SG_API_KEY` or a saved key) work as before.

## 1.3.1

- Node.js older than 18 now gets a clear error as soon as the tool starts, with the version you are running and the commands to install the standalone executable, which does not need Node.js. Before, npm printed an easy-to-miss engine warning and the tool carried on: the browser sign-in then failed with `fetch is not defined`, after you had already approved access. This also stops `--token` installs on those versions, which happened to work but were never supported. Node.js 18 and 20 keep working.

## 1.3.0

- The connect flow and `login` now send usage events to StackGuardian when an install starts, when you sign in and when it completes, so we can see where installs stop. They are tied to a random ID on your machine and carry your organization and region, never the key or the grant token. Sending adds at most two seconds to a run. Set `DO_NOT_TRACK=1` or `SG_NO_TELEMETRY=1` to turn them off. See "Usage analytics" in the README.
- The prompts suggested in "Next steps" start from your own code: deploy the Terraform in the current repository, create an OpenTofu workflow that waits for your approval, run an Ansible playbook as a workflow, and find out why a deployment failed. Before, they suggested summarizing your security posture, deploying a library template and upgrading template versions.
- When your organization has no cloud or git connector for what you're deploying, the `sg-create-workflow`, `sg-create-stack` and `sg-update-workflow` skills give you a link to the connector settings page for your organization and region, and wait while you add one. They no longer suggest continuing in a different organization. The workflow-groups link now points to your region's dashboard too; before, it always pointed to the Europe dashboard.

## 1.2.0

- The npm package is now `@stackguardian/mcp-wizard`: run `npx @stackguardian/mcp-wizard`. `add-sg-mcp` stops at 1.1.0. Your saved sign-in and installed skills carry over, so there is nothing to redo. The standalone executable and the install scripts keep the `add-sg-mcp` name.
- The hints the tool prints, such as "Run … login to switch", show the command you used: `npx @stackguardian/mcp-wizard …` from npm, `add-sg-mcp …` from the standalone executable. Before, they always said `add-sg-mcp`, which is not on your `PATH` when you run it through npx.

## 1.1.0

- Three more skills are installed with the server: `sg-create-stack` creates a stack (several workflows deployed together from a stack template) and walks you through each workflow's inputs; `sg-create-policy` adds a guardrail that blocks, warns on, or requires approval for infrastructure changes; `sg-manage-secrets` stores, rotates and deletes vault secrets and wires them into workflows. Run `npx add-sg-mcp@latest` (or the install script) again to get them. Before, only the three workflow skills were installed.
- `skills/README.md` explains each skill with example requests and the steps the agent takes you through.

## 1.0.7

- The agent picker shows its keys the whole time: space to select or unselect, enter to continue. Before, they only appeared after you pressed enter with nothing selected.
- The closing "Next steps" note suggests a few prompts to try in your agent, such as summarizing your security posture or finding out why a workflow run failed.

## 1.0.6

- `add-sg-mcp login` carries on after you sign in: it asks which coding agents should get the server, then installs the server and the skills, the same as `add-sg-mcp`. Before, it stopped at "Run add-sg-mcp to install the server and skills" and you had to run a second command. Without a terminal (CI, a pipe) `login` still only saves the credential.
- `npx add-sg-mcp` now signs in for a **grant token** by default: the browser opens the consent page, where you choose the organization, the roles the agent may use and the expiry. This is the only sign-in that opens the dashboard.
- An API key is no longer fetched through the browser. Pass it with `--token <api-key> --org <org> --region <eu|us>` (or `SG_API_KEY`, `SG_ORG`, `SG_REGION`). `--auth apikey` without a key now fails and says so, where it used to open a dashboard page that does not exist.
- Without `--auth`, a key you pass, or one saved by an earlier `--token` run, still selects the API key, so existing `--token` and CI setups are unchanged. `add-sg-mcp login` without a key always signs in for a grant.

## 1.0.5

- Fix the arrow keys in the standalone executable's prompts. Each Up or Down press was written back to the terminal, so the list was redrawn a line lower or higher every time: the region and agent lists repeated down the screen, or overwrote the lines above them. The npm package (`npx add-sg-mcp`) was not affected.

## 1.0.4

- The install scripts download from `dl.stackguardian.io`: `curl -fsSL https://dl.stackguardian.io/add-sg-mcp/install.sh | sh`, and `irm https://dl.stackguardian.io/add-sg-mcp/install.ps1 | iex` on Windows. On some networks the download from GitHub ran at under 100 KB/s, so the installer sat at "downloading" for several minutes. The GitHub release commands keep working and now fetch the executable from the same place.
- `install.sh` shows a progress bar while it downloads in a terminal.
- `ADD_SG_MCP_VERSION` finds releases from 1.0.4 on. For an older one, set `ADD_SG_MCP_DOWNLOAD_URL` to that GitHub release's download URL.

## [2.4.1] - 2026-09-29

- fix GitHub Copilot CLI global installs and detection to use `$COPILOT_HOME` (default `~/.copilot`), the directory Copilot CLI reads. With `XDG_CONFIG_HOME` set, add-mcp wrote `$XDG_CONFIG_HOME/mcp-config.json`, which Copilot CLI never loads, and detected Copilot CLI whenever that directory existed. An existing `$XDG_CONFIG_HOME/mcp-config.json` is left untouched; rerun the install to write the Copilot CLI path. Global `list` and `remove` now read the corrected path, so entries that exist only in the old file no longer show up there.

## [2.4.0] - 2026-09-07

- read and write OpenCode V2 `mcp.servers` configs, including mixed V1/V2 files. Existing V1 `mcp.<name>` entries stay in that shape; a native entry wins when the same name exists in both maps. New files still use the V1 shape. A rename keeps the server in its existing map; if the destination name already exists for the same server, the alias is removed. If that name is a different server, the rename fails and both entries stay. Sync will not add an OpenCode server under a name that already holds a different server, and does not delete an OpenCode alias a second time after the rename. A rename onto `mcp.timeout` / `mcp.servers` settings translates `enabled`/`disabled`, V1 millisecond `timeout` to native `timeout.request`, and OAuth `clientId`/`client_id` field names. Kilo Code is unchanged.
- write GitHub Copilot CLI project installs to `.mcp.json` (or an existing `.github/mcp.json` when `.mcp.json` is absent) with `mcpServers`, matching Copilot CLI 1.0.22+. `.vscode/mcp.json` stays the VS Code agent path. A project `.mcp.json` is shared with Claude Code; removing a server from either agent removes it for both.
- write Copilot CLI project files as strict JSON. Copilot CLI rejects comments and would otherwise skip the file after a successful install.
- refuse local Claude Code and Copilot CLI writes that would create `.mcp.json` beside an existing `.github/mcp.json`.
- keep `list` going when one agent's config is unreadable, print that agent's error, and exit nonzero. `remove` and `sync` report the same read errors, skip that file for every agent that uses it, and exit nonzero instead of treating it as empty.
- exit nonzero when any selected agent fails to install, and print `Failed` or `Installed with errors` instead of `Done!`.
- skip confirming a `sync` plan that cannot run, and exit nonzero when Copilot/Claude writes are blocked.
- add `pi` support through the [`pi-mcp-adapter`](https://github.com/nicobailon/pi-mcp-adapter) extension, with project installs to `.pi/mcp.json` and global installs to `$PI_CODING_AGENT_DIR/mcp.json` (default `~/.pi/agent/mcp.json`), including native `requestTimeoutMs` mapping; alias: `pi-agent`. Pi itself has no built-in MCP.
- add `mastracode` support with project installs to `.mastracode/mcp.json` and global installs to `~/.mastracode/mcp.json`, mapping `--scopes` to `oauth.scopes`; alias: `mastra`. Native files are used so installs do not share Claude Code's `.mcp.json`.
- refresh the registry from integrations.sh, preserve Algolia, MDN, Cosmic, SigNoz, and Zillow through the overlay, and remove unnecessary Authorization headers for Cosmic, SigNoz, and Zillow.

## [2.3.0] - 2026-08-23

- add `--bearer-token-env <name>` for remote servers. fx writes it as `bearer_token_env`. Other agents drop it with a warning. When the same run also passes `--header Authorization`, fx omits that header, warns, and keeps `bearer_token_env`; other agents keep the header. Authorization without `--bearer-token-env` still fails on fx. Empty, whitespace, and non-identifier names fail in the CLI and the SDK.

## [2.2.0] - 2026-08-23

- add `fx` support with global installs to `~/.fx/mcp.json`, using fx's `mcp` config key, `local`/`http`/`sse` server types, a command array for stdio, and `environment`. fx does not load repository-local MCP files, so there is no project install path. A literal `Authorization` header is rejected rather than written, because fx refuses that header at runtime.
- fix `sync` comparing command-array agents against `args` as stored, so a Cursor `command`/`args` pair and an fx command array for the same package no longer look like a conflict.

## [2.1.0] - 2026-08-12

- add `kilo-code` support with project installs to `kilo.json` and global installs to `~/.config/kilo/kilo.json`, using Kilo Code's `mcp` config key, `local`/`remote` server types, and per-server `timeout`. Existing `.kilo/`, `.kilocode/`, and root `kilo.jsonc` configs are reused instead of creating a second config; aliases: `kilo`, `kilocode`.
- add `kiro-cli` support with project installs to `.kiro/settings/mcp.json` and global installs to `~/.kiro/settings/mcp.json` (the same files the Kiro IDE reads), covering stdio and remote servers plus a native millisecond `timeout`; alias: `kiro`. Co-authored with @donatoaz ([#36](https://github.com/neon-solutions/add-mcp/pull/36))
- add `kimi-code` support with project installs to `.kimi-code/mcp.json` and global installs to `$KIMI_CODE_HOME/mcp.json` (default `~/.kimi-code/mcp.json`), using Kimi Code's `mcpServers` key, explicit `transport` field, and `toolTimeoutMs`; alias: `kimi`.
- fix `list`, `find`, `remove`, and `sync` for OpenCode-style servers that store the command and its arguments as a single array, which previously read as an empty entry and could not be matched or synced to other agents.
- prefer OpenCode's `opencode.jsonc` over `opencode.json` when both exist, write jsonc when neither does, and reuse an existing `.opencode/` config instead of creating a second file at the project root ([#96](https://github.com/neon-solutions/add-mcp/pull/96))

## [2.0.0] - 2026-07-22

- **BREAKING:** re-installing a server under an existing name now replaces that server's entire entry instead of deep-merging the new fields into the old entry. Callers that relied on omitted fields surviving a re-install must now pass the complete desired server configuration. This prevents stale fields from producing invalid hybrid configs — most damaging when an old stdio entry (`command`/`args`/`env`) was combined with a new remote install (`type`/`url`). Applies to the TOML, JSON, and YAML writers; unrelated servers and all other config sections are still preserved ([#83](https://github.com/neon-solutions/add-mcp/pull/83))
- add `grok-build` support with project installs to `.grok/config.toml` and global installs to `$GROK_HOME/config.toml` (default `~/.grok/config.toml`), using native `mcp_servers` TOML tables and `tool_timeout_sec`; alias: `grok`. Co-authored with @franjorub

## [1.14.1] - 2026-07-22

- recognize Gemini CLI's legacy `httpUrl` field across `list`, `remove`, and `sync`, preserving the endpoint and headers when syncing the server to other agents. Co-authored with @preciousimo ([#33](https://github.com/neon-solutions/add-mcp/issues/33), [#79](https://github.com/neon-solutions/add-mcp/pull/79))

## [1.14.0] - 2026-07-06

- move the default `find` / `search` registry to its new home at `https://add-mcp.com/registry/api/v1/servers` (label: "add-mcp registry"). The previous `mcp.agent-tooling.dev` URL keeps working; saved configs referencing it are migrated automatically on the next `find` / `search` run (custom labels are preserved, duplicates are deduped).

## [1.13.3] - 2026-07-06

- show registry result install targets, such as remote MCP URLs or package names, instead of reverse-domain registry IDs in `find` / `search` selection rows.

## [1.13.2] - 2026-07-06

- make `find` / `search` default to the integrations.sh registry on first run instead of prompting for an initial registry selection.

## [1.13.1] - 2026-07-05

- expand the `find` / `search` registry from integrations.sh data and update registry messaging to point maintainers to integrations.sh.

## [1.13.0] - 2026-06-29

- add interactive project/global scope selection after agent selection when every selected agent supports both scopes; `-g` still forces global and `-y` stays deterministic.
- use one shared install scope per run: selections that include any global-only agent now install globally for all selected agents instead of mixing project and global configs.

## [1.12.0] - 2026-06-21

- add `--auto-approve` and repeatable `--approve-tool <tool>` to preconfigure agent-level MCP tool approval. Capability-gated per client and mapped to each client's native mechanism: Codex writes approval modes to `config.toml` (`tools.<name>.approval_mode = "approve"`, or `default_tools_approval_mode` for all tools); Claude Code writes permission allow rules (`mcp__<server>__<tool>`, or `mcp__<server>` for all tools) to a separate settings file (`.claude/settings.local.json` for project installs, `~/.claude/settings.json` for global) while keeping the MCP server entry clean. Agents that don't support auto-approval have it dropped with a warning. Co-authored with @RhysSullivan ([#32](https://github.com/neon-solutions/add-mcp/pull/32))
- update Antigravity configuration to the latest shared MCP config path at `~/.gemini/config/mcp_config.json`, used by Antigravity, Antigravity IDE, and Antigravity CLI.

## [1.11.0] - 2026-06-20

- add `--timeout <ms>` and `--scopes <scopes>` (alias `--oauth-scopes`) flags for remote servers. Fields are capability-gated per client and mapped to each client's native shape: `--timeout` → Claude Code / Gemini CLI `timeout`; `--scopes` → Cursor `auth.scopes` and Gemini CLI `oauth.scopes`. Agents that don't support a field have it dropped with a warning, so other agents still receive it ([#51](https://github.com/neon-solutions/add-mcp/issues/51))
- make `transformConfig` required for every agent and gate writes through a single canonical schema, so only known fields are ever written to a client config (previously Claude Code, Claude Desktop, Gemini CLI, VS Code, and mcporter wrote the raw config and could leak unknown fields)

## [1.10.4] - 2026-05-23

- add `-h` shorthand for `--header` (use `--help` for help)

## [1.10.3] - 2026-05-23

- add `windsurf` support with global installs written to `~/.codeium/windsurf/mcp_config.json` (`mcpServers`); aliases: `codeium`, `cascade` ([#31](https://github.com/neon-solutions/add-mcp/pull/31))

## [1.10.2] - 2026-05-23

- fix command targets containing absolute, home-relative, dot-relative, or Windows drive paths to stay intact as the single executable command — previously `add-mcp "/Applications/My App/bin/server"` was naively split on spaces, producing `command: "/Applications/My"` with the rest treated as args (regression for paths with spaces, e.g. macOS `.app` bundles); use `--args` to pass arguments alongside a path target ([#29](https://github.com/neon-solutions/add-mcp/issues/29))

## [1.10.1] - 2026-05-22

- use single quotes in `--header` / `--env` "Use 'Key: Value' format." error messages so the example matches the recommended shell-quoting style (was double quotes, which contradicted the shell-expansion hint that recommends single quotes)

## [1.10.0] - 2026-05-21

- expose programmatic API

## [1.9.1] - 2026-05-21

- reject `--env "KEY="` with empty value (previously silently written to agent config, breaking the MCP server at runtime); error message now hints at shell expansion when a `${VAR}` was likely eaten
- hint at shell expansion in the `--header` error message when a value is empty (`--header "Key: ${UNSET}"` after the shell ate the placeholder) — suggests using single quotes to pass the `${VAR}` template literally
- option help text for `--header`, `--env`, and `--args` now mentions the single-quote requirement so the shell does not expand `${VAR}` placeholders

## [1.9.0] - 2026-05-21

- prompt for `${VAR}` template values in `--env`, `--header`, and `--args` flags during interactive mode (skipped optional keys are omitted from written config)
- prompt for package environment variables, headers, and registry `packageArguments` during `find` search installs (named flags preserved as `flag` + `value` argv pairs; positional order preserved; `-y` substitutes `${VAR}` with placeholders)
- fix `find` package installs to align argv ordering with registry `packageArguments`
- allow `pypi` `registryType` in registry entries used by `find`/`search`

## [1.8.1] - 2026-04-07

- fix `find` / `search` package installs to stop pinning npm versions and resolve latest implicitly

## [1.8.0] - 2026-04-05

- add `list` command to display installed MCP servers across detected agents
- add `sync` / `unify` command to synchronize server configurations across agents
- add `remove` command to remove MCP servers from agent configurations

## [1.7.0] - 2026-03-29

- add `find` / `search` command to search MCP registries and install servers
- deprecated `~/.agents/.mcp-lock.json` in favor of `~/.config/add-mcp/config.json`

## [1.6.0] - 2026-03-29

- add repeatable `--env KEY=VALUE` support for local stdio installs (package and command sources)

## [1.5.1] - 2026-03-01

- update Antigravity to support remote MCP servers via `serverUrl` config

## [1.5.0] - 2026-02-28

- Add support for Antigravity

## [1.4.0] - 2026-02-28

- Add support for MCPorter

## [1.3.0] - 2026-02-26

- Add support for Cline VSCode Extension and Cline CLI

## [1.2.2] - 2026-02-21

- fix Goose remote HTTP/SSE header support and simplify header capability handling
- fix Claude Desktop config to only support stdio (remote servers must be added through the Claude Desktop UI)

## [1.2.1] - 2026-02-17

fix Codex remote HTTP header key mapping

## [1.2.0] - 2026-02-16

add `--gitignore` option to append generated project MCP config paths to `.gitignore`

## [1.1.0] - 2026-02-14

add `github-copilot-cli` (Copilot CLI) support with project installs written to `.vscode/mcp.json` (same as VS Code) and global installs written to `~/.copilot/mcp-config.json` (`mcpServers`)

## [1.0.1] - 2026-02-14

fix OpenCode config detection and MCP command generation

## [1.0.0] - 2026-02-09

v1 release 🎉
