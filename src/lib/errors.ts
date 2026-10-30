export type SpreadconnectErrorCode =
  | "api_error"
  | "configuration_error"
  | "not_found"
  | "not_cancelable"
  | "validation_error";

export class SpreadconnectError extends Error {
  readonly code: SpreadconnectErrorCode;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(
    message: string,
    options: {
      code?: SpreadconnectErrorCode;
      retryable?: boolean;
      status?: number;
      cause?: unknown;
    } = {},
  ) {
    super(message);
    if (options.cause !== undefined) {
      Object.defineProperty(this, "cause", {
        configurable: true,
        value: options.cause,
      });
    }
    this.name = "SpreadconnectError";
    this.code = options.code ?? "api_error";
    this.retryable = options.retryable ?? false;
    this.status = options.status;
  }
}

export class SpreadconnectValidationError extends SpreadconnectError {
  constructor(message: string, cause?: unknown) {
    super(message, {
      code: "validation_error",
      retryable: false,
      cause,
    });
    this.name = "SpreadconnectValidationError";
  }
}

export class SpreadconnectConfigurationError extends SpreadconnectError {
  constructor(message: string) {
    super(message, {
      code: "configuration_error",
      retryable: false,
    });
    this.name = "SpreadconnectConfigurationError";
  }
}

export class SpreadconnectNotFoundError extends SpreadconnectError {
  constructor(message: string, status = 404) {
    super(message, {
      code: "not_found",
      retryable: false,
      status,
    });
    this.name = "SpreadconnectNotFoundError";
  }
}

export class SpreadconnectNotCancelableError extends SpreadconnectError {
  constructor(message: string, status?: number) {
    super(message, {
      code: "not_cancelable",
      retryable: false,
      status,
    });
    this.name = "SpreadconnectNotCancelableError";
  }
}

export const isSpreadconnectError = (error: unknown): error is SpreadconnectError =>
  error instanceof SpreadconnectError;
