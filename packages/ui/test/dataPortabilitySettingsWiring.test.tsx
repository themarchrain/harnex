// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import enUS from "@/i18n/locales/en-US.js";
import zhCN from "@/i18n/locales/zh-CN.js";
import { resolveSettingsSection } from "@/lib/settingsNavigation.js";
import {
  createSettingsPageConfig,
  isSettingsSectionAvailable,
} from "@/settings/settingsPageConfig.js";
import { SETTINGS_SEARCH_ITEMS } from "@/settings-search/settingsSearchIndex.js";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const UI_SRC_DIR = resolve(TEST_DIR, "../src");

const MODULE_IDS = ["sessions", "settings", "providers", "agentAssets", "memories"] as const;
const BACKUP_TABLE_COLS = ["module", "willAdd", "willSkip", "willOverwrite", "note"] as const;
const MIGRATION_STRATEGIES = ["merge", "overwrite"] as const;
const MIGRATION_ERROR_KINDS = ["scan", "preview", "apply"] as const;

const DYNAMIC_TEMPLATE_EXPANSIONS: Record<string, readonly string[]> = {
  "`settings.backupRestore.module.${name}.count`": MODULE_IDS.map(
    (id) => `settings.backupRestore.module.${id}.count`,
  ),
  "`settings.backupRestore.module.${props.moduleId}.label`": MODULE_IDS.map(
    (id) => `settings.backupRestore.module.${id}.label`,
  ),
  "`settings.backupRestore.module.${row.moduleId}.label`": MODULE_IDS.map(
    (id) => `settings.backupRestore.module.${id}.label`,
  ),
  "`settings.backupRestore.restore.table.${col}`": BACKUP_TABLE_COLS.map(
    (col) => `settings.backupRestore.restore.table.${col}`,
  ),
  "`settings.dataMigration.module.${moduleId}.badge`": MODULE_IDS.map(
    (id) => `settings.dataMigration.module.${id}.badge`,
  ),
  "`settings.dataMigration.module.${moduleId}.label`": MODULE_IDS.map(
    (id) => `settings.dataMigration.module.${id}.label`,
  ),
  "`settings.dataMigration.module.${row.moduleId}.label`": MODULE_IDS.map(
    (id) => `settings.dataMigration.module.${id}.label`,
  ),
  "`settings.dataMigration.error.${kind}Failed`": MIGRATION_ERROR_KINDS.map(
    (kind) => `settings.dataMigration.error.${kind}Failed`,
  ),
  "`settings.dataMigration.strategy.${item}.label`": MIGRATION_STRATEGIES.map(
    (item) => `settings.dataMigration.strategy.${item}.label`,
  ),
};

function extractPlaceholders(message: string): string[] {
  return [...new Set([...message.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!))].sort();
}

function collectReferencedKeys(): Set<string> {
  const sourceFiles = [
    "settings/BackupRestoreParts.tsx",
    "settings/BackupRestoreSection.tsx",
    "settings/DataMigrationParts.tsx",
    "settings/DataMigrationSection.tsx",
    "settings/settingsPageConfig.ts",
    "settings-search/settingsSearchIndex.ts",
  ];
  const keys = new Set<string>();
  for (const relPath of sourceFiles) {
    const content = readFileSync(resolve(UI_SRC_DIR, relPath), "utf8");
    for (const match of content.matchAll(
      /"(settings\.(?:backupRestore|dataMigration)\.[a-zA-Z0-9_.]+)"/g,
    )) {
      keys.add(match[1]!);
    }
    for (const match of content.matchAll(/`settings\.(?:backupRestore|dataMigration)\.[^`]+`/g)) {
      const expanded = DYNAMIC_TEMPLATE_EXPANSIONS[match[0]];
      expect(expanded, `Unmapped dynamic i18n template in ${relPath}: ${match[0]}`).toBeDefined();
      for (const key of expanded!) keys.add(key);
    }
  }
  return keys;
}

describe("data portability settings navigation, search, and i18n wiring", () => {
  it("restricts backupRestore and dataMigration to desktop and orders dataAndStats correctly", () => {
    expect(isSettingsSectionAvailable("backupRestore", true)).toBe(true);
    expect(isSettingsSectionAvailable("dataMigration", true)).toBe(true);
    expect(isSettingsSectionAvailable("backupRestore", false)).toBe(false);
    expect(isSettingsSectionAvailable("dataMigration", false)).toBe(false);
    expect(resolveSettingsSection("backupRestore")).toBe("backupRestore");
    expect(resolveSettingsSection("dataMigration")).toBe("dataMigration");

    const desktopConfig = createSettingsPageConfig({ isDesktop: true });
    const dataGroup = desktopConfig.settingsSectionGroups.find(
      (group) => group.id === "dataAndStats",
    );
    expect(dataGroup?.sections.map((section) => section.id)).toEqual([
      "dataSync",
      "backupRestore",
      "dataMigration",
      "usage",
      "projects",
      "worktrees",
      "archives",
    ]);
  });

  it("registers card-level desktop-only settings search entries without duplicating section nav items", () => {
    expect(
      SETTINGS_SEARCH_ITEMS.find((item) => item.id === "settings.backupRestore.nav"),
    ).toBeUndefined();
    expect(
      SETTINGS_SEARCH_ITEMS.find((item) => item.id === "settings.dataMigration.nav"),
    ).toBeUndefined();

    expect(
      SETTINGS_SEARCH_ITEMS.find((item) => item.id === "settings.backupRestore.export.title"),
    ).toEqual({
      id: "settings.backupRestore.export.title",
      section: "backupRestore",
      description: "settings.backupRestore.export.description",
      visibility: "desktop",
    });
    expect(
      SETTINGS_SEARCH_ITEMS.find((item) => item.id === "settings.backupRestore.restore.title"),
    ).toEqual({
      id: "settings.backupRestore.restore.title",
      section: "backupRestore",
      description: "settings.backupRestore.restore.description",
      visibility: "desktop",
    });
    expect(
      SETTINGS_SEARCH_ITEMS.find((item) => item.id === "settings.dataMigration.zcode.title"),
    ).toEqual({
      id: "settings.dataMigration.zcode.title",
      section: "dataMigration",
      description: "settings.dataMigration.zcode.description",
      visibility: "desktop",
    });
    expect(
      SETTINGS_SEARCH_ITEMS.find((item) => item.id === "settings.dataMigration.external.title"),
    ).toEqual({
      id: "settings.dataMigration.external.title",
      section: "dataMigration",
      description: "settings.dataMigration.external.description",
      visibility: "desktop",
    });
  });

  it("covers all referenced i18n keys with identical zh-CN and en-US key sets and placeholders", () => {
    const isPortabilityKey = (key: string) =>
      key.startsWith("settings.backupRestore.") || key.startsWith("settings.dataMigration.");
    const zhEntries = new Map<string, string>(
      Object.entries(zhCN).filter(([key]) => isPortabilityKey(key)),
    );
    const enEntries = new Map<string, string>(
      Object.entries(enUS).filter(([key]) => isPortabilityKey(key)),
    );

    const zhKeys = [...zhEntries.keys()].sort();
    const enKeys = [...enEntries.keys()].sort();
    expect(zhKeys).toEqual(enKeys);

    const referencedKeys = [...collectReferencedKeys()].sort();
    const missingFromLocales = referencedKeys.filter((key) => !zhEntries.has(key));
    expect(missingFromLocales).toEqual([]);
    const orphanLocaleKeys = zhKeys.filter((key) => !referencedKeys.includes(key));
    expect(orphanLocaleKeys).toEqual([]);

    for (const key of referencedKeys) {
      const zhValue = zhEntries.get(key) ?? "";
      const enValue = enEntries.get(key) ?? "";
      expect(zhValue.trim().length, `Empty zh-CN message for ${key}`).toBeGreaterThan(0);
      expect(enValue.trim().length, `Empty en-US message for ${key}`).toBeGreaterThan(0);
      expect(extractPlaceholders(zhValue), `Placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(enValue),
      );
    }

    expect(zhCN["settings.dataMigration.zcode.title"]).toBe("从原版 ZCode 迁移");
    expect(zhCN["settings.dataMigration.external.title"]).toBe("从外部 AI 工具迁移");
    expect(enUS["settings.dataMigration.zcode.title"]).toBe("Migrate from original ZCode");
    expect(enUS["settings.dataMigration.external.title"]).toBe("Migrate from external AI tools");
  });

  it("binds SettingsPage sections to localHostServices and aligns section headers", () => {
    const content = readFileSync(resolve(UI_SRC_DIR, "SettingsPage.tsx"), "utf8");
    expect(content).toContain('activeSection !== "dataSync" ?');
    expect(content).not.toContain('activeSection !== "backupRestore"');
    expect(content).not.toContain('id: "settings.dataMigration.description"');
    expect(content).toMatch(
      /activeSection === "backupRestore" && isDesktop \? \(\s*<ServiceProvider services=\{localHostServices\}>[\s\S]*?<BackupRestoreSection \/>/,
    );
    expect(content).toMatch(
      /activeSection === "dataMigration" && isDesktop \? \(\s*<ServiceProvider services=\{localHostServices\}>[\s\S]*?<DataMigrationSection \/>/,
    );
    const backupContent = readFileSync(
      resolve(UI_SRC_DIR, "settings/BackupRestoreSection.tsx"),
      "utf8",
    );
    expect(backupContent).not.toContain("<h2");
    expect(backupContent).not.toContain("settings.backupRestore.title");
    expect(backupContent).not.toContain("settings.backupRestore.description");
  });
});
