import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import {
  BACKUP_INVALID_ARCHIVE,
  BACKUP_INVALID_PASSWORD,
  BACKUP_PASSWORD_REQUIRED,
} from "@zcode/shared";
import { DataPortabilityError } from "./errors.js";

export const MIN_BACKUP_PASSWORD_LENGTH = 8;
export const BACKUP_ENVELOPE_MAGIC = Buffer.from("HARNEX-ENC-V1\0", "ascii");
export const BACKUP_SALT_BYTES = 32;
export const BACKUP_IV_BYTES = 12;
export const BACKUP_AUTH_TAG_BYTES = 16;
export const BACKUP_KEY_BYTES = 32;

export const BACKUP_SCRYPT_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
} as const;

const HEADER_BYTES = BACKUP_ENVELOPE_MAGIC.byteLength + BACKUP_SALT_BYTES + BACKUP_IV_BYTES;
const MIN_ENVELOPE_BYTES = HEADER_BYTES + BACKUP_AUTH_TAG_BYTES;

function assertValidPassword(password: string): void {
  if (
    typeof password !== "string" ||
    password.length < MIN_BACKUP_PASSWORD_LENGTH ||
    password.trim().length === 0
  ) {
    throw new DataPortabilityError(
      BACKUP_PASSWORD_REQUIRED,
      `Backup password must be at least ${MIN_BACKUP_PASSWORD_LENGTH} characters`,
    );
  }
}

function deriveEncryptionKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, BACKUP_KEY_BYTES, BACKUP_SCRYPT_PARAMS);
}

/**
 * 判断文件头是否携带 Harnex 加密备份魔数头 `HARNEX-ENC-V1\0`。
 */
export function isEncryptedArchiveEnvelope(head: Buffer | Uint8Array): boolean {
  if (head.byteLength < BACKUP_ENVELOPE_MAGIC.byteLength) {
    return false;
  }
  const magicSlice = Buffer.from(head.buffer, head.byteOffset, BACKUP_ENVELOPE_MAGIC.byteLength);
  return magicSlice.equals(BACKUP_ENVELOPE_MAGIC);
}

/**
 * 使用 `scryptSync` 派生密钥与 `AES-256-GCM` 认证加密封装明文 ZIP。
 * 二进制布局：`[magic 14B][salt 32B][iv 12B][authTag 16B][ciphertext]`，AAD 绑定魔数头、salt 与 IV。
 */
export function encryptArchiveBuffer(plainZip: Buffer, password: string): Buffer {
  assertValidPassword(password);
  const salt = randomBytes(BACKUP_SALT_BYTES);
  const iv = randomBytes(BACKUP_IV_BYTES);
  const header = Buffer.concat([BACKUP_ENVELOPE_MAGIC, salt, iv]);
  const key = deriveEncryptionKey(password, salt);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv, {
      authTagLength: BACKUP_AUTH_TAG_BYTES,
    });
    cipher.setAAD(header);
    const ciphertext = Buffer.concat([cipher.update(plainZip), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([header, authTag, ciphertext]);
  } finally {
    key.fill(0);
  }
}

/**
 * 解密并校验认证加密备份信封。
 * 先验证魔数头与最小长度（避免非加密或损坏文件误报口令问题），再校验口令与 GCM Tag。
 */
export function decryptArchiveBuffer(envelope: Buffer, password: string): Buffer {
  if (envelope.byteLength < MIN_ENVELOPE_BYTES || !isEncryptedArchiveEnvelope(envelope)) {
    throw new DataPortabilityError(
      BACKUP_INVALID_ARCHIVE,
      "Invalid or truncated encrypted backup archive",
    );
  }
  assertValidPassword(password);

  const saltStart = BACKUP_ENVELOPE_MAGIC.byteLength;
  const ivStart = saltStart + BACKUP_SALT_BYTES;
  const authTagStart = ivStart + BACKUP_IV_BYTES;
  const ciphertextStart = authTagStart + BACKUP_AUTH_TAG_BYTES;

  const header = envelope.subarray(0, HEADER_BYTES);
  const salt = envelope.subarray(saltStart, ivStart);
  const iv = envelope.subarray(ivStart, authTagStart);
  const authTag = envelope.subarray(authTagStart, ciphertextStart);
  const ciphertext = envelope.subarray(ciphertextStart);

  const key = deriveEncryptionKey(password, salt);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: BACKUP_AUTH_TAG_BYTES,
    });
    decipher.setAAD(header);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    throw new DataPortabilityError(
      BACKUP_INVALID_PASSWORD,
      "Invalid backup password or corrupted archive authentication tag",
      { cause: error },
    );
  } finally {
    key.fill(0);
  }
}
