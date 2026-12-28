---
name: diagnosing-mcp
description: Use to diagnose and fix Harnex MCP (Model Context Protocol) server configuration problems in the Harnex client. Applies when an MCP server will not connect, its tools (mcp__server__tool) do not appear, it shows as disabled, untrusted, or failed, connections time out, a command cannot be found, template variables are not expanded, or a server defined in a configuration file has no effect. Provides configuration locations, how to inspect status in Settings, common pitfalls, and a step-by-step localization and repair workflow.
---

# Diagnosing MCP Configuration

Goal: reduce any MCP problem to a single concrete file-field edit or trust action. A person inspects status from the client; an agent reads and edits the configuration files directly.

> Key points that are often misunderstood: the user configuration file is `~/.harnex/cli/config.json` (not `~/.zcode/cli/config.json`); `.agents/mcp.json` is a **compatibility fallback** (read only when the same scope's primary config has no MCP servers); and **workspace-declared MCP servers require trust** before they connect. In the desktop client, MCP status and repair live under **Settings → MCP Servers** (and the Plugins → MCP tab).

## 1. Configuration locations and precedence

| Scope | File | Field |
|---|---|---|
| User | `~/.harnex/cli/config.json` | `mcp.servers` |
| User (fallback) | `~/.agents/mcp.json` | `mcpServers` (used only if `~/.harnex/cli/config.json` has no MCP servers) |
| Workspace | `<repo>/.agents/settings.json` or `<repo>/zcode.json` (discovered walking from the working directory up to the repository root) | `mcp.servers` |
| Workspace (fallback) | `<repo>/.agents/mcp.json` | `mcpServers` (used only if the workspace config has no MCP servers) |
| Plugin | `<pluginRoot>/.mcp.json` or the manifest's `mcpServers` field | Keys are namespaced as `plugin:<plugin>:<server>` |

Within each scope, the primary config (`~/.harnex/cli/config.json` or the workspace `.agents/settings.json` / `zcode.json`) takes priority and `.agents/mcp.json` is a same-scope fallback: if that scope's primary config defines any MCP server, its `.agents/mcp.json` is ignored for those sources. Note the different key shape — config files use nested `mcp.servers`, while `.agents/mcp.json` uses a top-level `mcpServers`.

Override order across scopes for a same-named server: **CLI override → explicit runtime config → user → workspace → system defaults**. In short, **user overrides workspace**. Plugin-provided servers form the base layer and are overridden by explicit configuration.

**Trust and connection**: user-scoped and plugin-scoped servers connect automatically at session start. **Workspace-scoped servers require user trust**: an untrusted workspace server reports status `untrusted` and is not connected until the user clicks **Trust** in **Settings → MCP Servers** or in the chat banner ("Workspace MCP servers awaiting trust"). Trust is bound to the exact declaration digest and applies to **new or restarted chats**.

## 2. Configuration schema

- `stdio`: requires `command`; optional `args[]`, `cwd`, `env`, `enabled`, `timeoutMs`.
- `http` / `sse`: requires `url`; optional `headers`, `enabled`, `timeoutMs`.
- Standard field names are `env` for stdio environment variables and `headers` for HTTP/SSE request headers. `command` is a string and `args` is an array of strings; do not paste OpenCode-style `command: ["npx", "-y", "..."]` into the JSON editor.
- When `type` is omitted it is inferred: a `command` implies `stdio`, a `url` implies `http`. Legacy forms are migrated when the CLI config parser reads the file (`type: "remote"` → `http`, `environment` → `env`, `enable` → `enabled`, `http_headers` → `headers`). Prefer canonical fields (`env`, `headers`, `enabled`, `type: "http"`) in files that Settings reads.
- The configuration-file server schema is **strict**: an **unknown key causes the server to be dropped**.
- **Template variables `${...}` are expanded only for plugin-provided MCP servers** (for example `${CLAUDE_PLUGIN_ROOT}` / `${ZCODE_PLUGIN_ROOT}`, `${CLAUDE_PROJECT_DIR}`, `${user_config.KEY}`). Configuration-file MCP servers do **not** expand templates — use absolute paths there. (Template variable names still use their historical `ZCODE_` / `CLAUDE_` spellings.)
- The default timeout is 30000 ms.

Canonical examples:

```json
{
  "mcp": {
    "servers": {
      "mysql-local": {
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "@benborla29/mcp-server-mysql"],
        "env": {
          "MYSQL_HOST": "127.0.0.1",
          "MYSQL_PORT": "3306"
        }
      },
      "remote-reader": {
        "type": "http",
        "url": "https://example.com/mcp",
        "headers": {
          "Authorization": "Bearer ..."
        }
      }
    }
  }
}
```

## 3. How to inspect status

- **List and status**: open **Settings → MCP Servers** in the client. Each entry shows whether the server is connected, disabled, untrusted, disconnected, or failed, with any error inline. Plugin-provided servers are marked as built-in. For `untrusted` workspace servers, the detail shows that the current declaration awaits trust, with a **Trust** action.
- **After edits**: restart the affected session, or restart the Harnex client if the Settings page still shows stale data, then reopen **Settings → MCP Servers** to confirm the server status. Editing a workspace server's declaration invalidates prior trust for that declaration.
- **Standard-I/O error output** (the root cause of most failures): a stdio server's captured error stream is written to the Harnex log (`~/.harnex/cli/log/`). To see the full output, run the server's `command` with its arguments directly in a terminal.

## 4. Common pitfalls (symptom → cause → fix)

1. **Workspace server stays `untrusted` and never connects** — a server defined in `<repo>/.agents/settings.json`, `<repo>/zcode.json`, or `<repo>/.agents/mcp.json` shows `untrusted` or "Workspace MCP servers awaiting trust". Workspace servers require explicit trust, and trust changes apply to new or restarted chats. → Open **Settings → MCP Servers** and click **Trust** for that server (or click Trust in the chat banner), then start a new chat.
2. **`command not found`** — the server shows `failed` with an error such as `spawn npx ENOENT`. The `command` is not on `PATH`, or a relative path was not resolved. → Use an absolute path, add `cwd` when needed, and on Windows point at the `.cmd`/`.exe`.
3. **`${...}` reaches the process literally** — configuration-file MCP servers do not expand templates. → Use concrete absolute paths (templates are a plugin-only feature).
4. **Plugin is missing an environment value or secret** — the plugin reports a missing variable. → Set the plugin's configuration value (Plugins → the plugin's advanced settings) or export the required environment variable; sensitive values may only be placed in `env`/`headers`, not in `command`/`url`.
5. **Wrong transport type or unknown key** — the server is silently dropped. → Make `type` match the fields, remove any extra top-level keys (the schema is strict), and ensure exactly one of `command` (stdio) or `url` (http/sse) is present.
6. **Unexpected override** — editing the workspace `mcp.servers` entry has no effect. A same-named server in the user configuration is shadowing it (user overrides workspace for MCP). → Edit the user entry, or rename one of the servers.
7. **Connection or tool-listing timeout** — `failed ... timed out after 30000ms`. → Add `"timeoutMs": 60000` to that server, and address the slow startup.
8. **Only `Connection closed` with no cause** — the error stream was not surfaced in the status line. → Check the Harnex log (`~/.harnex/cli/log/`) for the captured error output, or run the `command` with its arguments in a terminal.
9. **JSON syntax error in the configuration file** — MCP servers (and possibly the whole file) go missing. → Validate the JSON, then fix the syntax.
10. **Server shows as disabled** — `enabled: false` (or legacy `enable: false`). → Set `"enabled": true` or remove the field.
11. **A desktop-managed server list overrides the file** — edits to configuration files have no effect because the client is supplying the MCP list. → Manage MCP through **Settings → MCP Servers** in that context.
12. **`.agents/mcp.json` edits have no effect, or use the wrong key** — a server added to `.agents/mcp.json` never appears. Either the same scope's primary config already defines MCP servers (so `.agents/mcp.json` is ignored as fallback for that scope), or the servers were placed under `mcp.servers` instead of the top-level `mcpServers` that `.agents/mcp.json` expects. → Move the definition into the primary config file for that scope (`~/.harnex/cli/config.json` or `<repo>/.agents/settings.json`), or ensure that scope's primary config has no MCP servers and use the top-level `mcpServers` key in `.agents/mcp.json`.
13. **Server name appears in logs but no MCP tools appear in the model request** — the desktop app read the server entry and passed its name to the runtime, but the server failed during startup, so `toolCount` and `registeredToolCount` are zero. A common cause is a legacy `environment` field in `~/.harnex/cli/config.json` that was not converted to `env`. → Rename `environment` to `env`, keep the values unchanged, restart Harnex, and reopen **Settings → MCP Servers**.
14. **Settings → MCP Servers crashes after JSON editing with `command.trim is not a function`** — the saved server has a non-string `command`, usually OpenCode-style `command: ["npx", "-y", "server"]`. → Edit `~/.harnex/cli/config.json` manually: set `"command": "npx"` and move the rest into `"args": ["-y", "server"]`, then restart the app.
15. **Looking in `~/.zcode/cli/config.json`** — old guides mention `~/.zcode`, but the user config is `~/.harnex/cli/config.json` (config root `~/.harnex/cli`). → Move or merge the `mcp.servers` block into `~/.harnex/cli/config.json`.

## 5. Localization workflow (in order; stop when the cause is found)

1. Confirm MCP is enabled (it is by default).
2. Open **Settings → MCP Servers** and read the status: `disabled` → pitfall 10; `untrusted` → pitfall 1 (click **Trust** and start a new chat); `failed (<error>)` → read the inline error and go to step 4; **not listed at all** → step 3.
3. Verify the configuration is loaded and valid: check the JSON validity of `~/.harnex/cli/config.json` and `<repo>/.agents/settings.json` (and `zcode.json`) — pitfall 9. A server that is in the file but not listed failed schema validation (pitfall 5 — look for unknown keys, wrong `type`, or a missing `command`/`url`); a server defined only in `.agents/mcp.json` but not appearing points to the fallback shadowing or wrong-key issue (pitfall 12).
4. Diagnose a `failed` server: `ENOENT` → pitfall 2; `timed out` → pitfall 7; `Connection closed` → pitfall 8; an http/sse network error → check proxy/CA, URL reachability, and `headers`.
5. If **Settings → MCP Servers** or service logs show `mcpServerCount` / server names but the model request has no `mcp__...` tools, check startup logs for `mcp.startup.completed` and `mcp.tools.registered`. If `toolCount=0` with failed statuses, inspect the config field names first (`env` vs `environment`, string `command` vs array `command`) before treating it as a model-selection issue.
6. If edits have no effect → pitfall 6 (user overrides workspace) or pitfall 11 (desktop-managed list).
7. If a `${...}` appears literally → pitfall 3 (configuration files do not expand templates) or pitfall 4 (an unset plugin variable).
8. Apply the concrete fix — most commonly editing `~/.harnex/cli/config.json` at `mcp.servers.<name>` (`command` / `args` / `cwd` / `env` / `headers` / `timeoutMs` / `enabled`) — then restart the session (and trust workspace servers if prompted) and reopen **Settings → MCP Servers** to confirm.
