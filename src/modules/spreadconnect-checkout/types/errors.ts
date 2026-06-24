export type SpreadconnectCheckoutErrorShape = {
  code: string;
  message: string;
  retryable: boolean;
  spreadconnect_status?: number | string;
  spreadconnect_reason?: string;
  context?: Record<string, unknown>;
};

export class SpreadconnectCheckoutError extends Error {
  code: string;
  retryable: boolean;
  spreadconnect_status?: number | string;
  spreadconnect_reason?: string;
  context?: Record<string, unknown>;

  constructor(error: SpreadconnectCheckoutErrorShape) {
    super(error.message);
    this.name = "SpreadconnectCheckoutError";
    this.code = error.code;
    this.retryable = error.retryable;
    this.spreadconnect_status = error.spreadconnect_status;
    this.spreadconnect_reason = error.spreadconnect_reason;
    this.context = error.context;
  }

  toJSON(): SpreadconnectCheckoutErrorShape {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      spreadconnect_status: this.spreadconnect_status,
      spreadconnect_reason: this.spreadconnect_reason,
      context: this.context,
    };
  }
}

const extractStatus = (error: unknown): number | string | undefined => {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const maybeError = error as {
    status?: number | string;
    response?: { status?: number | string };
  };

  return maybeError.status ?? maybeError.response?.status;
};

const extractReason = (error: unknown): string | undefined => {
  if (error instanceof Error) {
    return error.message;
  }

  if (!error || typeof error !== "object") {
    return undefined;
  }

  const maybeError = error as {
    rawBody?: string;
    message?: string;
    response?: { data?: unknown };
  };

  return (
    maybeError.message ??
    maybeError.rawBody ??
    (maybeError.response?.data
      ? JSON.stringify(maybeError.response.data)
      : undefined)
  );
};

export const normalizeSpreadconnectCheckoutError = (
  error: unknown,
  context?: Record<string, unknown>,
): SpreadconnectCheckoutError => {
  if (error instanceof SpreadconnectCheckoutError) {
    return error;
  }

  const status = extractStatus(error);
  const reason = extractReason(error);
  const statusNumber =
    typeof status === "number"
      ? status
      : typeof status === "string"
        ? Number.parseInt(status, 10)
        : undefined;

  const retryable =
    statusNumber === undefined || statusNumber === 408 || statusNumber >= 500;

  return new SpreadconnectCheckoutError({
    code: "spreadconnect_checkout_error",
    message: reason || "Spreadconnect checkout operation failed.",
    retryable,
    spreadconnect_status: status,
    spreadconnect_reason: reason,
    context,
  });
};
