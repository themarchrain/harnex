export const THEME_PRESET_IDS = [
  "harnex",
  "chatgpt",
  "vscode-plus",
  "notion",
  "absolutely",
] as const;
export type ThemePresetId = (typeof THEME_PRESET_IDS)[number];
export type ThemeMode = "light" | "dark";

export interface ThemePresetModeTokens {
  background: string;
  sidebar: string;
  header: string;
  panel: string;
  card: string;
  input: string;
  foreground: string;
  accent: string;
  diffAdded: string;
  diffRemoved: string;
}

export interface ThemePresetDefinition {
  id: ThemePresetId;
  name: string;
  light: ThemePresetModeTokens;
  dark: ThemePresetModeTokens;
}

export const THEME_PRESETS: Record<ThemePresetId, ThemePresetDefinition> = {
  harnex: {
    id: "harnex",
    name: "Harnex",
    light: {
      background: "#f8f8f8",
      sidebar: "#f0f0f0",
      header: "#ffffff",
      panel: "#ffffff",
      card: "#ffffff",
      input: "#ffffff",
      foreground: "#171717",
      accent: "#0b7fff",
      diffAdded: "#1e8a3e",
      diffRemoved: "#e03131",
    },
    dark: {
      background: "#161616",
      sidebar: "#161616",
      header: "#202020",
      panel: "#202020",
      card: "#2b2b2b",
      input: "#2b2b2b",
      foreground: "#f5f5f5",
      accent: "#4099ff",
      diffAdded: "#46bf72",
      diffRemoved: "#ff5c5c",
    },
  },
  chatgpt: {
    id: "chatgpt",
    name: "ChatGPT",
    light: {
      background: "#ffffff",
      sidebar: "#f9f9f9",
      header: "#ffffff",
      panel: "#ffffff",
      card: "#ffffff",
      input: "#ffffff",
      foreground: "#0d0d0d",
      accent: "#0169cc",
      diffAdded: "#00a240",
      diffRemoved: "#e02e2a",
    },
    dark: {
      background: "#212121",
      sidebar: "#181818",
      header: "#212121",
      panel: "#212121",
      card: "#282828",
      input: "#282828",
      foreground: "#dfdfdf",
      accent: "#0285ff",
      diffAdded: "#00a240",
      diffRemoved: "#e02e2a",
    },
  },
  "vscode-plus": {
    id: "vscode-plus",
    name: "VSCode Plus",
    light: {
      background: "#ffffff",
      sidebar: "#f3f3f3",
      header: "#ffffff",
      panel: "#ffffff",
      card: "#ffffff",
      input: "#ffffff",
      foreground: "#000000",
      accent: "#007acc",
      diffAdded: "#008000",
      diffRemoved: "#ee0000",
    },
    dark: {
      background: "#1e1e1e",
      sidebar: "#252526",
      header: "#1e1e1e",
      panel: "#1e1e1e",
      card: "#252526",
      input: "#252526",
      foreground: "#d4d4d4",
      accent: "#007acc",
      diffAdded: "#369432",
      diffRemoved: "#f44747",
    },
  },
  notion: {
    id: "notion",
    name: "Notion",
    light: {
      background: "#ffffff",
      sidebar: "#f7f7f5",
      header: "#ffffff",
      panel: "#ffffff",
      card: "#ffffff",
      input: "#ffffff",
      foreground: "#37352f",
      accent: "#3183d8",
      diffAdded: "#008000",
      diffRemoved: "#a31515",
    },
    dark: {
      background: "#191919",
      sidebar: "#202020",
      header: "#191919",
      panel: "#191919",
      card: "#222222",
      input: "#252525",
      foreground: "#d9d9d8",
      accent: "#3183d8",
      diffAdded: "#4ec9b0",
      diffRemoved: "#f44747",
    },
  },
  absolutely: {
    id: "absolutely",
    name: "Absolutely",
    light: {
      background: "#f9f9f7",
      sidebar: "#f2f1ec",
      header: "#f9f9f7",
      panel: "#f9f9f7",
      card: "#ffffff",
      input: "#ffffff",
      foreground: "#2d2d2b",
      accent: "#cc7d5e",
      diffAdded: "#00c853",
      diffRemoved: "#ff5f38",
    },
    dark: {
      background: "#2d2d2b",
      sidebar: "#252523",
      header: "#2d2d2b",
      panel: "#2d2d2b",
      card: "#343431",
      input: "#363633",
      foreground: "#f9f9f7",
      accent: "#cc7d5e",
      diffAdded: "#00c853",
      diffRemoved: "#ff5f38",
    },
  },
};
