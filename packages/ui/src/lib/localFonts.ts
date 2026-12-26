export interface LocalFontDataLike {
  family: string;
}

export type LocalFontCatalogStatus = "ready" | "failed" | "unsupported";

export interface LocalFontCatalog {
  status: LocalFontCatalogStatus;
  families: readonly string[];
}

type QueryLocalFontsWindow = Window & {
  queryLocalFonts?: (options?: { postscriptNames?: string[] }) => Promise<LocalFontDataLike[]>;
};

let cachedFamilies: readonly string[] | null = null;
let inflightLoad: Promise<LocalFontCatalog> | null = null;

export function normalizeLocalFontFamilies(
  fonts: readonly LocalFontDataLike[] | null | undefined,
): string[] {
  if (!Array.isArray(fonts)) {
    return [];
  }
  const families = new Set<string>();
  for (const font of fonts) {
    const family = typeof font?.family === "string" ? font.family.trim() : "";
    if (family) {
      families.add(family);
    }
  }
  return Array.from(families).sort((left, right) => left.localeCompare(right));
}

export async function loadLocalFontCatalog(): Promise<LocalFontCatalog> {
  if (cachedFamilies && cachedFamilies.length > 0) {
    return { status: "ready", families: cachedFamilies };
  }
  if (inflightLoad) {
    return inflightLoad;
  }
  const queryLocalFonts =
    typeof window === "undefined" ? undefined : (window as QueryLocalFontsWindow).queryLocalFonts;
  if (typeof queryLocalFonts !== "function") {
    return { status: "unsupported", families: [] };
  }
  inflightLoad = Promise.resolve()
    .then(() => queryLocalFonts.call(window))
    .then((fonts): LocalFontCatalog => {
      const families = normalizeLocalFontFamilies(fonts);
      if (families.length === 0) {
        return { status: "failed", families: [] };
      }
      cachedFamilies = families;
      return { status: "ready", families };
    })
    .catch((): LocalFontCatalog => ({ status: "failed", families: [] }))
    .finally(() => {
      inflightLoad = null;
    });
  return inflightLoad;
}

export async function loadLocalFontFamilies(): Promise<readonly string[]> {
  const catalog = await loadLocalFontCatalog();
  return catalog.families;
}

export function resetLocalFontCacheForTests(): void {
  cachedFamilies = null;
  inflightLoad = null;
}
