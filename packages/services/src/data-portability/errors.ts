import type { DataPortabilityErrorCode } from "@zcode/shared";

/**
 * 数据移植引擎的结构化错误，向调用方透传固定错误码而不暴露口令或敏感内容。
 */
export class DataPortabilityError extends Error {
  readonly code: DataPortabilityErrorCode;

  constructor(code: DataPortabilityErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DataPortabilityError";
    this.code = code;
  }
}

export function isDataPortabilityError(error: unknown): error is DataPortabilityError {
  return error instanceof DataPortabilityError;
}
