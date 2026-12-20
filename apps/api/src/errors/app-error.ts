export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'STATE_CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'ENDPOINT_URL_REJECTED'
  | 'RATE_LIMITED'
  | 'INTERNAL';

export interface ErrorDetail {
  path: string;
  message: string;
}

/**
 * Application error thrown by services and middleware, mapped to the standard
 * JSON error envelope by the error-handler middleware.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details?: ErrorDetail[];

  constructor(code: ErrorCode, httpStatus: number, message: string, details?: ErrorDetail[]) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}
