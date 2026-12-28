---
name: diagnosing-hooks
description: Use to diagnose and fix Harnex hook configuration problems in the Harnex client. Applies when a hook does not trigger, a workspace hook is pending trust, an event name is wrong, a matcher does not match a tool name, a script is not executable, template variables are not expanded, a timeout unit is mistaken (seconds versus milliseconds), the command and process field styles are mixed, a hook's JSON output fails validation, a hook blocks the session unexpectedly, or configuration-file hooks are not enabled. Provides configuration sources, the hooks schema, how to inspect and trust hooks in the client, and a step-by-step localization and repair workflow.
---

# Diagnosing Hook Configuration

Goal: reduce any hook problem to a single concrete fix or a trust review action.

> Two facts that are often misunderstood:
> - **Workspace (project) configuration hooks require trust review.** A hook declared in `<repo>/.agents/settings.json` or `<repo>/zcode.json` will not execute until the user trusts it in **Settings → Hooks** (or the in-chat hook review banner). User-level hooks in `~/.harnex/cli/config.json` with `hooks.enabled: true` and plugin hooks from enabled plugins do not go through that workspace trust prompt.
> - **Plugin hooks from any marketplace are runnable.** Once a plugin is enabled, its hooks run just like built-in plugin hooks.

## 1. Configuration sources and merging

- **Configuration-file hooks**: the top-level `hooks` key in `~/.harnex/cli/config.json` (user) or the workspace `<repo>/.agents/settings.json` / `zcode.json` (project, discovered from cwd up to the repo root). Shaped as `{ enabled?, timeoutMs?, maxOutputBytes?, events: { <Event>: [ { matcher?, hooks: [...] } ] } }`.
  - User config hooks run when `hooks.enabled: true` is set.
  - Workspace config hooks must also pass the **workspace hook trust** gate: pending hooks are reported as `pendingCount` and skipped with reason `workspace_hooks_blocked_untrusted` until trusted.
- **Plugin hooks**: each plugin's `hooks/hooks.json` (or its manifest `hooks` field). Plugin hooks are appended after configuration hooks and run when the plugin is enabled.

## 2. Hooks schema

Plugin `hooks.json` uses an outer `"hooks"` wrapper around the event map; configuration files put the event map under `hooks.events`:

```json
{ "hooks": { "<Event>": [ { "matcher": "...", "hooks": [ { "type": "command"|"process", ... } ] } ] } }
```

In a configuration file (`config.json`), the same array lives at `"hooks": { "enabled": true, "events": { "<Event>": [ ... ] } }`.

- **Event names (exactly seven)**: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`. Any other name is an unsupported event. (Events such as `Notification`, `SubagentStop`, and `PreCompact` are **not** supported.)
- **The matcher is a case-sensitive regular expression**, tested against the event's match value:
  - `SessionStart` → one of `startup`, `resume`, `fork` (opening a forked session before its first input), `clear`, `compact`
  - Tool events (`PreToolUse`, `PostToolUse`, `PermissionRequest`, `PostToolUseFailure`) → the **tool name** (`Bash`, `Read`, `Write`, `Edit`, `Agent`, …), with aliases `Task` ↔ `Agent` and `Write`/`Edit` ← `ApplyPatch`
  - `UserPromptSubmit` → the prompt text; `Stop` → the response preview
  - An omitted matcher matches everything; an invalid regular expression never matches (silently)
- **`type: "command"`**: `command` (a shell string); optional `shell`, `timeout` (in **seconds**), `timeoutMs` (in milliseconds, takes precedence), `statusMessage`, and `async`.
  - With `async: true`, the command runs in the background independently of the current turn and its output cannot change the action that already continued. With `async` omitted (foreground), it runs inline and can block or inject context.
- **`type: "process"`**: `command` (an executable) plus `args[]` (an argument vector run without a shell, the most portable choice), `timeoutMs` (in **milliseconds**), and `statusMessage`.
- Timeout resolution: `timeoutMs` → `timeout × 1000` → the configuration's `timeoutMs` → a default of 60000 ms.
- Template variables (expanded in the command and each argument, and also injected as environment variables): `${CLAUDE_PROJECT_DIR}` / `${ZCODE_PROJECT_DIR}`, `${CLAUDE_SESSION_ID}`; and, for plugin hooks only, `${CLAUDE_PLUGIN_ROOT}` / `${ZCODE_PLUGIN_ROOT}` and the plugin data directory. These template variable spellings remain `ZCODE_` / `CLAUDE_` internally. A skill-directory variable is not valid in a hook and raises an error.
- **Hook output**: standard output is parsed as JSON (a strict schema — any extra key fails validation), or you may use exit codes: `0` passes, `2` blocks (a deny for `PreToolUse`/`PermissionRequest`), and any other non-zero raises an error. `additionalContext` is injected into the conversation; `PreToolUse` may return a permission decision of `allow`/`ask`/`deny`; `Stop` may request continuation (up to three times).

## 3. How to inspect hooks

- **In the client**:
  - **Settings → Hooks**: view hook configurations per workspace and review pending workspace hooks. Click **Trust** on the pending review card (or the in-chat review banner) to authorize the workspace hooks. Trust applies to the repository and its worktrees; if the hook declaration changes afterwards, review is required again.
  - **Settings → Plugins** → open a plugin's detail view to see the hooks it registers and whether each is runnable.
- **As an agent**: read `hooks/hooks.json` (or the manifest `hooks` field) for a plugin, and the `hooks` block of `~/.harnex/cli/config.json` and `<repo>/.agents/settings.json` / `zcode.json` for configuration hooks.
- **Execution** (fired, timed out, blocked, skipped due to trust) is recorded in the Harnex log (`~/.harnex/cli/log/`), with the hook's source, matcher, outcome, duration, and a preview of its error stream.

## 4. Common pitfalls (symptom → cause → fix)

1. **Workspace hook is pending trust** — hooks in `<repo>/.agents/settings.json` never fire, or the UI reports pending hooks to review. Workspace hooks are blocked until trusted. → Open **Settings → Hooks**, review the pending hook card for the workspace, and click **Trust** (or trust via the chat banner), then start a new run. If the configuration changed after a previous trust, confirm trust again.
2. **User configuration-file hooks do not run** — user hooks added under `hooks.events.*` never fire. User config hooks are disabled unless `hooks.enabled: true` is set. → Set `"hooks": { "enabled": true, ... }` in `~/.harnex/cli/config.json`.
3. **Wrong event name** — the hook never triggers. → Use exactly one of the seven supported events.
4. **Matcher does not match (tool name, case, or regex)** — it is registered but never fires for the tool you expect. The matcher is a case-sensitive regular expression; `"bash"` will not match `Bash`, and an invalid expression never matches. → Use the exact tool name or a correct expression (for example `"Edit|Write"`), or omit the matcher to match all. Remember the aliases `Task` → `Agent` and `Write`/`Edit` → `ApplyPatch`.
5. **Script is not executable** — `permission denied`, with a failed outcome. The script was installed without the executable bit. → Run `chmod +x` on it, or invoke it through an interpreter, e.g. `{"type":"command","command":"bash \"${CLAUDE_PLUGIN_ROOT}/hooks/x.sh\""}` for a plugin hook.
6. **Template variable not expanded** — a literal `${...}` or an empty path. Only recognized variables are expanded, and `${CLAUDE_PLUGIN_ROOT}` / `${ZCODE_PLUGIN_ROOT}` are available only for plugin hooks. → Use only supported variables for that hook's source.
7. **Timeout unit mistaken** — the hook is killed with a timed-out outcome. `command`'s `timeout` is in **seconds**; `process`'s `timeoutMs` is in **milliseconds**. `timeout: 500` means 500 seconds; `timeoutMs: 5` means 5 milliseconds. → Use `"timeout": <seconds>` for a command hook and `"timeoutMs": <milliseconds>` for a process hook.
8. **Command and process fields mixed** — the hook is dropped. A `process` hook accepts only `command`, `args`, and `timeoutMs`; a `command` hook accepts `command`, `shell`, `timeout`, and `timeoutMs`. → Match the fields to the `type`.
9. **JSON output fails validation** — the hook ran but its effect was discarded and the run marked failed. The output was not valid JSON, contained an extra key (the schema is strict), or its event-specific output named the wrong event. → Emit only the recognized keys with the correct event name, or emit nothing (empty output is fine) and rely on exit codes.
10. **`async: true` does not block or rewrite the turn** — the session does not wait for an async hook's JSON decision. `async: true` runs the command in the background, so its output cannot affect the turn that already continued. → Remove `async` (foreground default) when you need permission decisions, `additionalContext`, or `Stop` continuation; use `async: true` only for fire-and-forget side effects.
11. **Cross-platform failure** — it works on one operating system but not another. A `command` hook runs through a shell, so POSIX syntax fails on Windows. → Prefer a `process` hook (an argument vector, no shell), or ship a polyglot wrapper script and keep hook scripts extensionless.
12. **A hook blocks the session unexpectedly** — a tool is denied or the run halts. The hook returned a block, exited with code 2, or returned a `deny` decision. → Inspect the block's reason in the log; fix the script's exit code — return 0 to pass and reserve 2 for a deliberate block.
13. **Hook written in `~/.zcode/cli/config.json` or `<repo>/.zcode/hooks.json`** — neither is the active config path. → Move user hooks to `~/.harnex/cli/config.json` (`hooks.events`) and project hooks to `<repo>/.agents/settings.json` or `<repo>/zcode.json`, then trust the workspace hooks.

## 5. Localization workflow (in order)

1. **Is trust or `enabled` blocking it?** For workspace hooks, open **Settings → Hooks** and check whether the hook bundle is pending review — click **Trust** if so (pitfall 1). For user config hooks, confirm `hooks.enabled: true` (pitfall 2).
2. **Enumerate what is registered.** In **Settings → Plugins**, open the plugin's detail view to confirm plugin hooks are present and runnable, and that its plugin is enabled. For configuration hooks, read the `hooks` block in `~/.harnex/cli/config.json` and the workspace config directly.
3. **Event name and matcher.** Check against the seven events; confirm the match value and the case-sensitive expression; test by omitting the matcher (which matches everything).
4. **Executable and interpreter.** Confirm the script has its executable bit, or invoke it explicitly via `bash`/`node`.
5. **Run it by hand.** Feed a sample hook input to the script and inspect the exit code and output — `0` plus valid JSON is healthy, `2` is a deliberate block, any other non-zero is a failure.
6. **Observe live.** Trigger the event and read the hook run records in the log (`~/.harnex/cli/log/`) (outcome, reasonCode, duration, error-stream preview) to distinguish untrusted skips from timeouts, failures, and deliberate blocks.
