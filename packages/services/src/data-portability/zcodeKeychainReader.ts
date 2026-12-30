import { createDecipheriv, createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DATA_PORTABILITY_UNSAFE_PATH } from "@zcode/shared";
import {
  createLegacyCredentialCipher,
  readSystemKeyringPassword,
} from "@zcode/shared/credential-security";
import { DataPortabilityError } from "./errors.js";
import { isPortableProviderApiKeyCredentialKey } from "./providerConfigPortability.js";

export const ORIGINAL_ZCODE_KEYCHAIN_SERVICE = "ZCode Credential Encryption";

const OS_CIPHERTEXT_PREFIX = "enc:v2:os:";
const ENV_CIPHERTEXT_PREFIX = "enc:v2:env:";
const LEGACY_CIPHERTEXT_PREFIX = "enc:v1:";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_SECRET_FILE_BYTES = 32;
const MAX_SECRET_FILE_BYTES = 4096;
const KEY_FINGERPRINT_PATTERN = /^[a-f0-9]{24}$/;
const ENCODED_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

export interface OriginalZCodeKeyStore {
  get(): Promise<string | null>;
}

export interface ReadOriginalZCodeCredentialsOptions {
  readonly credentialsFilePath: string;
  readonly keyStore?: OriginalZCodeKeyStore;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ReadOriginalZCodeCredentialsResult {
  readonly credentials: Record<string, string>;
  readonly warnings: string[];
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(value: string | Buffer): Buffer {
  return createHash("sha256").update(value).digest();
}

function computeKeyFingerprint(key: Buffer): string {
  return sha256(key).toString("hex").slice(0, 24);
}

/**
 * 计算原版 ZCode 凭据文件对应的系统钥匙串账号标识。
 */
export function computeZCodeCredentialKeyringAccount(credentialsFilePath: string): string {
  return sha256(resolve(credentialsFilePath)).toString("hex");
}

function decryptAesGcmPayload(payload: string, key: Buffer): string | null {
  const parts = payload.split(".");
  if (parts.length !== 3 || parts.some((part) => !BASE64URL_PATTERN.test(part))) {
    return null;
  }
  const [iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, "base64url"));
  if (!iv || !tag || !ciphertext || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    return null;
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function parseV2CiphertextBody(body: string): { fingerprint: string; payload: string } | null {
  const sepIndex = body.indexOf(":");
  if (sepIndex <= 0) {
    return null;
  }
  const fingerprint = body.slice(0, sepIndex);
  const payload = body.slice(sepIndex + 1);
  if (!KEY_FINGERPRINT_PATTERN.test(fingerprint) || payload.length === 0) {
    return null;
  }
  return { fingerprint, payload };
}

async function readCredentialSecretFileCandidates(
  credentialsFilePath: string,
  env: Readonly<Record<string, string | undefined>>,
  warnings: string[],
): Promise<Buffer[]> {
  const secretPath = join(dirname(credentialsFilePath), "credential-secret");
  let info;
  try {
    info = await lstat(secretPath);
  } catch (error) {
    if (isNotFoundError(error)) {
      const envSecret = env.ZCODE_CREDENTIAL_SECRET;
      if (typeof envSecret === "string" && envSecret.length > 0) {
        return [sha256(envSecret)];
      }
      return [];
    }
    warnings.push("Failed to inspect original ZCode credential-secret file");
    return [];
  }

  if (info.isSymbolicLink() || !info.isFile()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      "Refusing non-regular original ZCode credential-secret file",
    );
  }

  let content: string;
  try {
    content = await readFile(secretPath, "utf8");
  } catch {
    warnings.push("Failed to read original ZCode credential-secret file");
    return [];
  }

  const byteLength = Buffer.byteLength(content, "utf8");
  if (byteLength < MIN_SECRET_FILE_BYTES || byteLength > MAX_SECRET_FILE_BYTES) {
    warnings.push("Original ZCode credential-secret file size is outside the valid range");
    return [];
  }

  return [sha256(content)];
}

/**
 * 严格只读解析并解密原版 ZCode `v2/credentials.json` 中的便携供应商 API Key。
 *
 * 不变量：
 * - 拒绝符号链接或非常规文件（包含同目录 `credential-secret`）；
 * - 仅处理通过 `isPortableProviderApiKeyCredentialKey` 的键，无便携键时零钥匙串、零密钥文件访问；
 * - 仅在遇到 `enc:v2:os:` 条目时懒加载一次系统钥匙串，永不执行写入或修改原版文件。
 */
export async function readOriginalZCodePortableCredentials(
  options: ReadOriginalZCodeCredentialsOptions,
): Promise<ReadOriginalZCodeCredentialsResult> {
  const resolvedPath = resolve(options.credentialsFilePath);
  let info;
  try {
    info = await lstat(resolvedPath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return { credentials: {}, warnings: [] };
    }
    throw error;
  }

  if (info.isSymbolicLink() || !info.isFile()) {
    throw new DataPortabilityError(
      DATA_PORTABILITY_UNSAFE_PATH,
      "Refusing non-regular original ZCode credentials file",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(resolvedPath, "utf8")) as unknown;
  } catch {
    return {
      credentials: {},
      warnings: ["Original ZCode credentials file is not valid JSON"],
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      credentials: {},
      warnings: ["Original ZCode credentials file must contain a JSON object"],
    };
  }

  const portableEntries = Object.entries(parsed).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" && isPortableProviderApiKeyCredentialKey(entry[0]),
  );

  // 无便携凭据键时直接返回，确保不触碰系统钥匙串与私有密钥文件。
  if (portableEntries.length === 0) {
    return { credentials: {}, warnings: [] };
  }

  const env = options.env ?? process.env;
  const warnings: string[] = [];
  const credentials: Record<string, string> = {};

  let osKeyPromise: Promise<Buffer | null> | undefined;
  let osKeyWarningRecorded = false;
  const loadOsKey = (): Promise<Buffer | null> => {
    osKeyPromise ??= (async () => {
      let encoded: string | null;
      try {
        encoded = options.keyStore
          ? await options.keyStore.get()
          : await readSystemKeyringPassword(
              ORIGINAL_ZCODE_KEYCHAIN_SERVICE,
              computeZCodeCredentialKeyringAccount(resolvedPath),
            );
      } catch {
        if (!osKeyWarningRecorded) {
          osKeyWarningRecorded = true;
          warnings.push("Original ZCode keychain entry could not be read");
        }
        return null;
      }

      if (encoded === null) {
        if (!osKeyWarningRecorded) {
          osKeyWarningRecorded = true;
          warnings.push("Original ZCode keychain entry is unavailable");
        }
        return null;
      }

      if (!ENCODED_KEY_PATTERN.test(encoded)) {
        if (!osKeyWarningRecorded) {
          osKeyWarningRecorded = true;
          warnings.push("Original ZCode keychain entry has an invalid format");
        }
        return null;
      }

      const decoded = Buffer.from(encoded, "base64url");
      if (decoded.length !== KEY_BYTES) {
        if (!osKeyWarningRecorded) {
          osKeyWarningRecorded = true;
          warnings.push("Original ZCode keychain entry has an invalid key length");
        }
        return null;
      }
      return decoded;
    })();
    return osKeyPromise;
  };

  let envKeysPromise: Promise<Buffer[]> | undefined;
  const loadEnvKeys = (): Promise<Buffer[]> => {
    envKeysPromise ??= readCredentialSecretFileCandidates(resolvedPath, env, warnings);
    return envKeysPromise;
  };

  let legacyCipher: ReturnType<typeof createLegacyCredentialCipher> | undefined;
  const getLegacyCipher = () => {
    legacyCipher ??= createLegacyCredentialCipher(
      env.ZCODE_CREDENTIAL_SECRET
        ? { ...env, HARNEX_CREDENTIAL_SECRET: env.ZCODE_CREDENTIAL_SECRET }
        : env,
    );
    return legacyCipher;
  };

  for (const [key, rawValue] of portableEntries) {
    if (!rawValue.startsWith("enc:")) {
      if (rawValue.length > 0) {
        credentials[key] = rawValue;
      }
      continue;
    }

    if (rawValue.startsWith(OS_CIPHERTEXT_PREFIX)) {
      const parsedBody = parseV2CiphertextBody(rawValue.slice(OS_CIPHERTEXT_PREFIX.length));
      if (!parsedBody) {
        warnings.push(`Skipped credential "${key}": malformed encrypted format`);
        continue;
      }
      const osKey = await loadOsKey();
      if (!osKey) {
        warnings.push(`Skipped credential "${key}": keychain key unavailable`);
        continue;
      }
      if (computeKeyFingerprint(osKey) !== parsedBody.fingerprint) {
        warnings.push(`Skipped credential "${key}": keychain key fingerprint mismatch`);
        continue;
      }
      const plaintext = decryptAesGcmPayload(parsedBody.payload, osKey);
      if (plaintext === null) {
        warnings.push(`Skipped credential "${key}": failed to decrypt credential`);
        continue;
      }
      if (plaintext.length > 0) {
        credentials[key] = plaintext;
      }
      continue;
    }

    if (rawValue.startsWith(ENV_CIPHERTEXT_PREFIX)) {
      const parsedBody = parseV2CiphertextBody(rawValue.slice(ENV_CIPHERTEXT_PREFIX.length));
      if (!parsedBody) {
        warnings.push(`Skipped credential "${key}": malformed encrypted format`);
        continue;
      }
      const candidates = await loadEnvKeys();
      const matchedKey = candidates.find(
        (candidate) => computeKeyFingerprint(candidate) === parsedBody.fingerprint,
      );
      if (!matchedKey) {
        warnings.push(
          `Skipped credential "${key}": credential-secret key unavailable or mismatched`,
        );
        continue;
      }
      const plaintext = decryptAesGcmPayload(parsedBody.payload, matchedKey);
      if (plaintext === null) {
        warnings.push(`Skipped credential "${key}": failed to decrypt credential`);
        continue;
      }
      if (plaintext.length > 0) {
        credentials[key] = plaintext;
      }
      continue;
    }

    if (rawValue.startsWith(LEGACY_CIPHERTEXT_PREFIX)) {
      try {
        const plaintext = getLegacyCipher().decrypt(rawValue);
        if (plaintext.length > 0) {
          credentials[key] = plaintext;
        }
      } catch {
        warnings.push(`Skipped credential "${key}": failed to decrypt legacy credential`);
      }
      continue;
    }

    warnings.push(`Skipped credential "${key}": unsupported encrypted prefix`);
  }

  return { credentials, warnings };
}
