/**
 * Typed errors. Every failure a tool can return has a stable `code`, a plain
 * message, and a `hint` that says what to do next. Messages never carry secret
 * values: they are passed through the redactor before they leave the process.
 */
export const ERROR_CODES = [
  "CONFIG_MISSING",
  "INVALID_INPUT",
  "UNSUPPORTED_ENV",
  "NOT_SCAFFOLDED",
  "SCAFFOLD_CONFLICT",
  "TOOLCHAIN_MISSING",
  "BUILD_FAILED",
  "WASM_MISSING",
  "EXEC_FAILED",
  "T3_AUTH",
  "T3_RPC",
  "INSUFFICIENT_CREDIT",
  "AGENT_FORBIDDEN",
  "CONTRACT_ID_UNKNOWN",
  "TRACTION_PUBLISH_FAILED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class SealkitError extends Error {
  override readonly name = "SealkitError";
  readonly code: ErrorCode;
  readonly hint: string;
  readonly retryable: boolean;

  constructor(code: ErrorCode, message: string, hint: string, options?: { retryable?: boolean; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.hint = hint;
    this.retryable = options?.retryable ?? false;
  }

  toJSON(): { code: ErrorCode; message: string; hint: string; retryable: boolean } {
    return { code: this.code, message: this.message, hint: this.hint, retryable: this.retryable };
  }
}

export function isSealkitError(err: unknown): err is SealkitError {
  return err instanceof SealkitError;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
