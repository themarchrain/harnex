---
name: diagnosing-plugins
description: Use to diagnose and fix Harnex plugin and marketplace problems in the Harnex client. Applies when a plugin is not listed, adding a marketplace or installing a plugin fails, a plugin is enabled but its skills or commands are missing, a built-in plugin still appears after being disabled, a plugin is not enabled as expected, a plugin.json manifest has a parse error, a plugin name is invalid, a dependency is unresolved or blocked across marketplaces, or a sensitive configuration value cannot be entered in the interface. Provides the plugin lifecycle, manifest schema, how to manage plugins in the client, and a step-by-step localization and repair workflow.
---

# Diagnosing Plugin Configuration

Goal: reduce any plugin problem to a single concrete fix.

Plugins are managed in **Settings → Plugins**. The plugin page lets you enable/disable and configure installed plugins, and discover or add marketplaces.

> Key facts:
> - Enable/disable state is stored under `plugins` in `~/.harnex/cli/config.json` (not `~/.zcode/cli/config.json`).
> - The official plugin marketplace id is still `zcode-plugins-official`, but its source is now **local bundled seed data** (`source: "bundled"`), not the remote CDN `marketplace.json`. Built-in plugins therefore appear and install from the local seed without contacting `cdn-zcode.z.ai` for the catalog.
> - Harnex does not require an official account to enable built-in plugins, add custom marketplaces, or install local plugins.
> - For cloning marketplace repositories behind a proxy, Harnex reads the proxy from `HARNEX_HTTP_PROXY` (a bare `http_proxy` is not used; the environment variable name remains `HARNEX_HTTP_PROXY`).

## 1. Plugin lifecycle and persistence

- **Discovery sources** (first match wins): inline directories, bundled official plugins (local seed), the official plugin cache (`<plugins storage>/cache/zcode-plugins-official/<name>/<version>/`), and marketplace-installed plugins. The entire subsystem is governed by the `plugins.enabled` master switch (default true).
- **Manifest location** (probed in order): `.zcode-plugin/plugin.json` (preferred), then `.claude-plugin/plugin.json`, then `.codex-plugin/plugin.json`. A plugin's identity is `<name>@<marketplace>` (for example `harnex-guide@zcode-plugins-official`).
- **Enable/disable resolution**: per work-mode (`modeEnabledPlugins` / `workMode`) and workspace overrides apply to user-facing built-ins; explicit toggles win over defaults. Work mode is `coding` by default or `office` (General mode); in coding mode `documents`, `pdf`, `presentations`, and `spreadsheets` default to off, while office/general mode defaults them on. A disabled plugin still appears in the list as disabled, but its components resolve to nothing.
- **Persistence** (all under `plugins` in `~/.harnex/cli/config.json`): the enable/disable maps, per-plugin configuration values, work mode, and the list of suppressed (uninstalled) built-ins (`suppressedBuiltins`). Because a built-in plugin ships with the application and cannot be deleted, "uninstalling" one records a suppression marker that hides it from discovery.
- **Built-in seeding**: on first launch and on content/version changes, bundled official plugins are materialized into the plugin cache and registered in the official marketplace listing. The local official marketplace only exposes built-in seeded plugins; community plugins from the old remote CDN catalog are no longer listed by default, though users can add custom marketplaces.

## 2. Manifest schema

- **plugin.json**: requires `name` (matching `^[a-z0-9][a-z0-9._-]{0,127}$`); optional `version` (defaults to `0.0.0`), `description`, `commands`/`skills`/`hooks`/`mcpServers`/`agents`, and `userConfig`.
- **Recorded but not executed**: `channels`, `lspServers`, `outputStyles`, `settings`.
- Component paths are validated: an absolute path or one that escapes the plugin root is rejected as an invalid component path.
- **userConfig**: `type` is one of `string`, `number`, `boolean`, `directory`, or `file`, with `title`, `description`, `default`, `required`, and `sensitive`. A **`sensitive: true` field is disabled in the interface and cannot be entered there** (use a config entry or environment variable instead).
- **marketplace.json**: `{ name, plugins[], pluginRoot?, allowCrossMarketplaceDependenciesOn? }`. Each `plugins[].source` may be a relative path string or an object of kind `directory`, `github`, `git`, `url`, or `git-subdir`; `npm` and `pip` sources are not supported.

## 3. Managing plugins in the client

- **Discover / install**: in **Settings → Plugins**, browse available listings. Built-in listings come from the local seed; external marketplace listings appear after adding their source. Click the install action on a card to install from a marketplace.
- **Enable / disable**: toggle the switch on the plugin's row. Toggles on user-facing built-ins apply to the active work mode; disabling removes all of its components from new session turns.
- **Configure**: open the plugin's detail view to set its non-sensitive `userConfig` values (sensitive fields cannot be entered here). Avoid changing values in workspace scope if you want them shared globally — workspace scope overrides user scope for workspace-only settings.
- **Uninstall / restore**: uninstalling a marketplace plugin removes its installed record; uninstalling a built-in suppresses it (adds it to `suppressedBuiltins`) and restores from the listing when restored.
- **Add a marketplace**: the **add marketplace** (`+`) action on the marketplace view accepts a GitHub repository (`owner/repo`), a Git URL, a URL to a `marketplace.json`, a local directory, or a local file. Custom and local marketplaces work independently of the built-in official marketplace.

## 4. Common pitfalls (symptom → cause → fix)

1. **A community plugin from the official CDN catalog is not listed** — the default `zcode-plugins-official` source is now local bundled seed data, so community plugins that only existed on `https://cdn-zcode.z.ai/...` are no longer listed by default. → Add a custom marketplace source containing that plugin, or point the marketplace source at a user-managed directory/URL/file. Do not try to restore official CDN defaults by editing `known_marketplaces.json` with reserved ids from user config — reserved official ids declared in user config are ignored (with diagnostic `plugin_marketplace_declaration_reserved`).
2. **Adding a marketplace or installing fails to clone** — an error such as `RPC failed`, `timed out`, or `early EOF` (after retries). The clone process did not inherit the shell proxy. → Set `HARNEX_HTTP_PROXY=http://host:port` (Harnex reads the proxy only from this variable; a bare `http_proxy` is ignored).
3. **Enabled but its skills or commands are missing** — a component path escapes the plugin root, the plugin is disabled for the active work mode, or you are looking for a skill in the wrong place. → Open the plugin's detail view to check component paths, check **Settings → Skills** / **`/` menu** for plugin-contributed skills, and verify the plugin is enabled in the current work mode.
4. **A built-in plugin still appears after being disabled, or returns after uninstalling** — the toggle was applied in a different work mode (`modeEnabledPlugins`) or the suppression state was read from a different storage/config root (`HARNEX_STORAGE_DIR` or `storage.dir` changes the plugin storage location). → Check `modeEnabledPlugins` for the current `workMode` and the effective `pluginStorageRoot` in `~/.harnex/cli/config.json`.
5. **Not enabled as expected — listed as enabled but a skill reports "not found" in the session** — session discovery differs from the listing view, or the skill is shadowed by a higher-precedence copy. → Verify the plugin's skills are actually available in the session (via **Settings → Skills** and the `/` menu), and check skill shadowing with the `diagnosing-skills` workflow.
6. **Manifest parse error** — the JSON is invalid, is not an object, or has a missing/invalid `name`. → Fix it into a valid object whose `name` matches the pattern.
7. **Invalid plugin name** — the name violates `^[a-z0-9][a-z0-9._-]{0,127}$`. → Rename. Note that a built-in plugin's `name` in `plugin.json` must match its official definition name (for example `harnex-guide`) or seeding/identity checks fail.
8. **Unresolved or cross-marketplace dependency** — a dependency lives in another marketplace not listed in `allowCrossMarketplaceDependenciesOn`, is missing, or forms a cycle. → Add the target marketplace to `allowCrossMarketplaceDependenciesOn`, install the missing dependency's marketplace, or break the cycle. Dependencies are written as `name@marketplace`.
9. **Version shows 0.0.0 or updates are not detected** — Git/URL plugins often lack a top-level version, and official plugins track updates by content hash. → Confirm the installed record and the manifest entry both carry their source revision.
10. **A sensitive configuration value cannot be set** — the field is disabled in the plugin settings UI because `sensitive: true` fields cannot be entered there. → Set the value directly in `~/.harnex/cli/config.json` plugin config (user scope) or provide it via an environment variable referenced by the plugin's MCP/hooks config.
11. **A `filesystem`/`sea`/`bundled` source reports "unsupported"** — a built-in plugin's cache path is missing or stale, or the local bundled partition has not been seeded yet. → Re-seed the plugin (clear its entry under `<plugins storage>/cache/zcode-plugins-official/<name>/` so it is materialized again on next launch).

## 5. Localization workflow (in order)

1. **Is the subsystem on?** Check `plugins.enabled` in `~/.harnex/cli/config.json` (false means everything is empty).
2. **Look at the plugin.** In **Settings → Plugins**, confirm whether the plugin is present and enabled for the current work mode; open its detail view for its source, components, and any warnings.
3. **Classify by presence.** Entirely absent → either a custom marketplace was never added (add it and install) or it was a CDN-only listing no longer seeded by default (pitfall 1). Present but disabled → check the work-mode enable state. Present and enabled but broken at runtime → a component-path problem (pitfall 3) or a session-versus-listing divergence (pitfall 5).
4. **Built-in issues.** Check `suppressedBuiltins` and `modeEnabledPlugins` in `~/.harnex/cli/config.json` against the built-in listing, and confirm the plugin cache under `<plugins storage>/cache/zcode-plugins-official/` is current.
5. **Installation and network.** For custom marketplaces, reproduce the clone with `HARNEX_HTTP_PROXY` set and look for retryable-error signatures. Built-in plugins do not need network to seed.
6. **Session-versus-listing divergence.** If the plugin shows enabled but its capabilities are absent in the session, confirm its skills and commands actually appear in the session (Settings → Skills, the `/` menu) rather than only in the listing.
