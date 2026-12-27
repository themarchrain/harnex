---
name: harnex-configuration-guide
description: Use when configuring Harnex's extension resources (MCP servers, slash commands, skills, hooks, and plugins) or instruction files such as AGENTS.md in the Harnex client. Explains where each resource is configured at the user and workspace scope, the discovery order, precedence, and merge rules, plus guidance on which location to choose. Use when someone asks how to add an MCP server, command, skill, hook, plugin, or AGENTS.md instructions, where a configuration file lives, why a configuration is not taking effect, or needs routing to a specific diagnostic skill.
---

# Harnex Configuration Guide

Harnex supports five types of extension resources, plus AGENTS.md instruction files. This skill is the **map**: it tells you where each resource is configured and how conflicts are resolved. For "something is not working, how do I fix it," follow the routing to the `diagnosing-*` skills at the end.

## Product facts to keep straight

- **No official account is required**: Harnex runs locally against whatever model provider you configure. There is no official sign-in gate for local configuration, skills, commands, hooks, MCP servers, or built-in plugins.
- **No usage telemetry reporting**: CLI and desktop telemetry reporting have been removed. Internal runtime execution spans are no-ops and do not send usage data to an official endpoint.
- **Do not point users to official ZCode account or marketplace dashboards.** Built-in plugins seed locally; the official plugin marketplace id `zcode-plugins-official` is served from the local bundled seed, not a remote CDN catalog. Users can still add their own marketplace sources (GitHub, Git URL, local directory, or file).

## How things are configured

There are two ways to work with configuration in the Harnex client, and this plugin serves both:

- **A person** manages resources through the client's graphical interface — **Settings → Plugins** (with **Plugins / MCP / Skills / Commands** tabs), **Settings → MCP Servers**, **Settings → Skills**, **Settings → Commands**, **Settings → Hooks**, **Settings → Subagents**, and the **`/` menu** in the input box.
- **An agent** repairs configuration by reading and editing the underlying files directly with its file tools. The locations and rules below are what an agent uses to find the right file and field.

## Scopes and the main configuration files

- **User scope** — lives under your home directory and applies to every workspace.
- **Workspace scope** — lives inside a repository and applies only to that project; can be shared with a team through version control.
- **User configuration file**: `~/.harnex/cli/config.json`. Holds MCP servers, hooks, plugin enable/disable state, and skill/command disable overrides.
- **Workspace configuration file**: `<repo>/.zcode/config.json` or `<repo>/zcode.json` (these file names are still the internal config paths Harnex reads; there is no `~/.zcode` home config). Hook and MCP discovery walks from the current working directory up to the repository root.
- **User instruction file**: `~/.harnex/AGENTS.md`. Applies as default instructions for every workspace.
- **Workspace instruction file**: `<repo>/AGENTS.md` (and `.zcode/AGENTS.md` / `.agents/AGENTS.md` as workspace candidates). Applies only to that project; the current workspace path is searched upward until the project root.

## The five resources at a glance

| Resource | Form | User scope | Workspace scope | Conflict rule |
|---|---|---|---|---|
| **Skills** | Directory + `SKILL.md` | `~/.harnex/skills/`, `~/.agents/skills/` | `<repo>/.agents/skills/` only (project `.zcode/skills` and `.harnex/skills` are NOT scanned) | Identity is the file path; on load the **first same-named skill in discovery order wins** (project before user, explicit roots before defaults) |
| **Commands** | `.md` file | `~/.harnex/commands/`, `~/.agents/commands/` | `<repo>/.zcode/commands/`, `<repo>/.agents/commands/` (walking from cwd up to repo root) | Deduplicated by normalized command name; **first match wins** (explicit roots, then user, then workspace; `.zcode` before `.agents`) |
| **MCP** | JSON object | `~/.harnex/cli/config.json` → `mcp.servers` (fallback `~/.agents/mcp.json` → `mcpServers` if the user config declares no MCP servers) | `<repo>/.zcode/config.json` or `<repo>/zcode.json` → `mcp.servers` (fallback `<repo>/.agents/mcp.json` → `mcpServers` if that project config declares no MCP servers) | **User overrides workspace** for a same-named server; workspace-declared servers require **user trust** before connecting |
| **Hooks** | `hooks` config object | `~/.harnex/cli/config.json` → `hooks` | `<repo>/.zcode/config.json` or `<repo>/zcode.json` → `hooks` | User-level config hooks run when `hooks.enabled: true`; workspace/project config hooks also require **trust review**; plugin hooks are appended |
| **Plugins** | Directory + `plugin.json` | Installed from a marketplace; enable/disable state stored in `~/.harnex/cli/config.json` | — | A plugin contributes skills, commands, hooks, MCP servers, and agents |
| **Instructions** | `AGENTS.md` file | `~/.harnex/AGENTS.md` | `<repo>/AGENTS.md` | User default instructions load first, then workspace instructions load later so the workspace can narrow or override broad defaults |

> Note: `.agents/mcp.json` is a **compatibility fallback** for MCP within a scope. It uses a top-level `mcpServers` key, whereas the config file uses nested `mcp.servers`.

## Instructions / AGENTS.md: merge order

`AGENTS.md` is not a skill, command, hook, MCP server, or plugin. It is the instruction file Harnex loads into the model context for broad behavior rules.

- **User scope**: `~/.harnex/AGENTS.md`. Use this for personal defaults that should apply in every workspace, such as preferred language, review style, or local workflow conventions.
- **Workspace scope**: `<repo>/AGENTS.md` (with `.zcode/AGENTS.md` or `.agents/AGENTS.md` checked as workspace candidates). Use this for repository-specific rules such as architecture boundaries, testing requirements, and commit policy.
- **Resolution**: Harnex searches for the workspace instruction file from the current working directory upward until the detected project root.
- **Merge order**: when both files exist, Harnex injects `~/.harnex/AGENTS.md` first, then the workspace instruction file. Workspace instructions appear later, so they can narrow or override broad user defaults for that repository.
- **Creation**: the built-in `/init` command creates or updates the workspace `AGENTS.md` (and respects an existing `.zcode/AGENTS.md` or `.agents/AGENTS.md`); it explicitly does **not** write `~/.harnex/AGENTS.md`.

## Skills and commands: discovery order

**Skills** (roots are ordered by ascending priority; the first matching skill name wins on load):

1. Explicitly configured skill roots (`skills.roots`) and plugin roots
2. Workspace `.agents/skills` — from the current working directory up to the git repository root (deeper directories win); project `.zcode/skills` and `.harnex/skills` are **never** scanned
3. User `~/.harnex/skills`
4. User `~/.agents/skills` (and other external skill directories enabled in `SKILL_SOURCE_DEFINITIONS`, e.g. `~/.codex/skills` when enabled)
5. Additional directories and bundled skill roots

**Commands** (locations are scanned in this order):

1. Explicitly configured command roots
2. User `~/.harnex/commands` and `~/.agents/commands`
3. Workspace `<dir>/.zcode/commands` and `<dir>/.agents/commands` — from the current directory up to the git repository root; `.zcode` is scanned before `.agents`
4. Additional directories and enabled **plugin** command roots

- **Skills merge**: identity is the file path, so same-named skills at different paths are **all discovered**, but only the first in discovery order is loaded — higher-precedence copies shadow the rest.
- **Commands merge**: the key is the normalized command name, and the **first match wins**; duplicates are ignored. Nested directories join into the name with a colon: `review/code.md` becomes `/review:code` (not `/review/code`).

## MCP: merge, trust, and auto-connect

- **Override order** for a same-named server: CLI override → explicit runtime config → user config → workspace config → system defaults. In short, **user overrides workspace**. Plugin-provided servers form the base layer and are overridden by explicit configuration.
- **Trust for workspace servers**: MCP servers declared in user config connect without a workspace trust prompt. Servers declared in **workspace** config (`<repo>/.zcode/config.json`, `<repo>/zcode.json`, or fallback `<repo>/.agents/mcp.json`) must be **trusted** before they are admitted: their status shows `untrusted` (pending trust) until the user clicks **Trust** in **Settings → MCP Servers** (or the chat banner "Workspace MCP servers awaiting trust"). Trust applies to **new or restarted chats**.
- If a workspace MCP entry changes, its declaration digest changes and it asks for trust again.

## Hooks: essentials

- Supported events (exactly seven): `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`.
- **User configuration hooks** run when `hooks.enabled: true` is set in `~/.harnex/cli/config.json`.
- **Workspace configuration hooks** also go through a trust review: when workspace hooks are pending review, open **Settings → Hooks** and click **Trust** for that workspace. Trust covers the declared command/hook configuration; scripts referenced by relative path can be re-verified.
- Plugin hooks are appended after configuration hooks, and plugin hooks run for enabled plugins.

## Plugins: essentials

- Managed in **Settings → Plugins**. A plugin directory carries a manifest at `.zcode-plugin/plugin.json` (the compatibility names `.claude-plugin/` and `.codex-plugin/` are also recognized). The minimal manifest requires only `name` (matching `^[a-z0-9][a-z0-9._-]{0,127}$`).
- Component fields: `commands`, `skills`, `hooks`, `mcpServers`, `agents` (each may be a directory name, an array, or inline). The fields `channels`, `lspServers`, `outputStyles`, and `settings` are recorded but not executed.
- Enable/disable state is stored under `plugins` in `~/.harnex/cli/config.json`. A built-in plugin can be disabled but not uninstalled.
- The built-in marketplace `zcode-plugins-official` comes from local seed data. Marketplaces can also be added from a GitHub repository, a Git URL, a local directory, or a file.

## Choosing where to configure

- Personal, used across projects → user scope (`~/.harnex/...` or `~/.agents/...`).
- Team- or project-shared, versioned with the repository → workspace scope (`<repo>/.zcode/...` or `.agents/...`), keeping in mind that project skills must live in `.agents/skills/` and workspace MCP/hooks require trust.
- Personal default instructions → `~/.harnex/AGENTS.md`; repository-specific instructions → `<repo>/AGENTS.md`. If both exist, keep broad preferences in the user file and project rules in the workspace file.
- Secrets → never commit them to version control; use environment variables or local user settings.

## When something is wrong — route to a diagnostic skill

When a configuration is read but has no effect, or reports an error, load the matching skill. Each provides a symptom → cause → check → fix workflow, covering both what to click in the client and which file and field an agent should edit:

- MCP server not connecting, tools missing, `untrusted`, or timing out → **`diagnosing-mcp`**
- A skill is not discovered, not triggering, shadowed, or disabled → **`diagnosing-skills`**
- A `/command` is missing, overridden, has a frontmatter error, or arguments do not substitute → **`diagnosing-commands`**
- A hook does not trigger, is pending trust, its matcher does not match, or its script is not executable → **`diagnosing-hooks`**
- A plugin is not listed, fails to install, has missing components, or is not enabled → **`diagnosing-plugins`**
