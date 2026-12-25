export interface LocalFontDataLike {
  family: string;
}

type QueryLocalFontsWindow = Window & {
  queryLocalFonts?: (options?: { postscriptNames?: string[] }) => Promise<LocalFontDataLike[]>;
};

let cachedFamilies: readonly string[] | null = null;
let inflightLoad: Promise<readonly string[]> | null = null;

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

export async function loadLocalFontFamilies(): Promise<readonly string[]> {
  if (cachedFamilies) {
    return cachedFamilies;
  }
  if (inflightLoad) {
    return inflightLoad;
  }
  const queryLocalFonts =
    typeof window === "undefined" ? undefined : (window as QueryLocalFontsWindow).queryLocalFonts;
  if (typeof queryLocalFonts !== "function") {
    cachedFamilies = [];
    return cachedFamilies;
  }
  inflightLoad = (async () => {
    try {
      const fonts = await queryLocalFonts.call(window);
      cachedFamilies = normalizeLocalFontFamilies(fonts);
      return cachedFamilies;
    } catch {
      cachedFamilies = [];
      return cachedFamilies;
    } finally {
      inflightLoad = null;
    }
  })();
  return inflightLoad;
}

export function resetLocalFontCacheForTests(): void {
  cachedFamilies = null;
  inflightLoad = null;
}
