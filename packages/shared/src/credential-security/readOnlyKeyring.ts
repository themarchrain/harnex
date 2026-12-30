import type { CredentialKeyFailureDiagnostic, CredentialKeyFailureStage } from "./contract.js";

const UNAVAILABLE_CODE = "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE";
const INVALID_ARGUMENT_CODE = "KEYRING_INVALID_ARGUMENT";
const NODE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const OS_ERROR_NUMBER_PATTERN = /\b(?:Windows error code|os error) (\d{1,10})\b/;
const WINDOWS_ERROR_NAME_PATTERN = /\bWindows (ERROR_[A-Z_]{1,48})\b/;

const WINDOWS_NAMED_ERRORS: Readonly<Record<string, number>> = {
  ERROR_INVALID_PARAMETER: 87,
  ERROR_INVALID_FLAGS: 1004,
  ERROR_NOT_FOUND: 1168,
  ERROR_NO_SUCH_LOGON_SESSION: 1312,
  ERROR_BAD_USERNAME: 2202,
};

function sanitizeNativeErrorDiagnostic(
  stage: CredentialKeyFailureStage,
  error: unknown,
): CredentialKeyFailureDiagnostic {
  const diagnostic: CredentialKeyFailureDiagnostic = { stage };
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (typeof code === "string" && NODE_ERROR_CODE_PATTERN.test(code)) {
    diagnostic.errorCode = code;
  }
  if (typeof message === "string") {
    const number = OS_ERROR_NUMBER_PATTERN.exec(message)?.[1];
    const name = WINDOWS_ERROR_NAME_PATTERN.exec(message)?.[1];
    const osCode = number !== undefined ? Number(number) : name && WINDOWS_NAMED_ERRORS[name];
    if (typeof osCode === "number" && Number.isSafeInteger(osCode)) {
      diagnostic.osCode = osCode;
    }
  }
  return diagnostic;
}

function createKeyringReadError(stage: CredentialKeyFailureStage, error: unknown): Error {
  // 只保留受控错误码与系统错误号，避免将原生异常文本中的路径或系统细节透传到上层。
  const diagnostic = sanitizeNativeErrorDiagnostic(stage, error);
  return Object.assign(new Error("System keyring read failed"), {
    code: UNAVAILABLE_CODE,
    diagnostic,
  });
}

/**
 * 纯只读查询指定 service 与 account 对应的系统钥匙串密码。
 * 不执行任何写入、删除、重置或文件落盘操作。
 */
export async function readSystemKeyringPassword(
  service: string,
  account: string,
): Promise<string | null> {
  if (
    typeof service !== "string" ||
    service.trim().length === 0 ||
    typeof account !== "string" ||
    account.trim().length === 0
  ) {
    throw Object.assign(new Error("Keyring service and account must be non-empty strings"), {
      code: INVALID_ARGUMENT_CODE,
    });
  }

  let AsyncEntryCtor: typeof import("@napi-rs/keyring").AsyncEntry;
  try {
    ({ AsyncEntry: AsyncEntryCtor } = await import("@napi-rs/keyring"));
  } catch (error) {
    throw createKeyringReadError("load", error);
  }

  try {
    const entry = new AsyncEntryCtor(service, account, {
      linux: { store: "secret-service" },
    });
    const password = await entry.getPassword();
    return typeof password === "string" ? password : null;
  } catch (error) {
    throw createKeyringReadError("read", error);
  }
}
